<?php
/** Content Attestation の発行 */

namespace Profile\Issue;

/** 画像ブロック(wp-block-image クラス)配下の img 要素を選択する XPath */
const WP_BLOCK_IMAGE_XPATH = '//*[contains(@class, "wp-block-image")]//img';

/** 動画ブロック(wp-block-video クラス)配下の video 要素を選択する XPath */
const WP_BLOCK_VIDEO_XPATH = '//*[contains(@class, "wp-block-video")]//video';

/** External Resource Target として署名する要素 (integrity 属性のある画像ブロックの img 要素と動画ブロックの video 要素) を選択する XPath */
const EXTERNAL_RESOURCE_XPATH = WP_BLOCK_IMAGE_XPATH . '[@integrity] | ' . WP_BLOCK_VIDEO_XPATH . '[@integrity]';

/**
 * 動画ブロックの video 要素に付与する、添付ファイル ID を表すクラスの接頭辞
 *
 * 画像ブロックの img 要素には WordPress が `wp-image-{添付ID}` クラスを付けるが、動画ブロックの video 要素には無い。
 * 署名時に CSS セレクターで要素を特定できるよう、描画時にこのクラスを付与する。
 */
const VIDEO_ATTACHMENT_CLASS_PREFIX = 'wp-video-';

/** 添付ファイル ID を表すクラスの接頭辞 (要素名ごと) */
const ATTACHMENT_CLASS_PREFIXES = array(
	'img'   => 'wp-image-',
	'video' => VIDEO_ATTACHMENT_CLASS_PREFIX,
);

require_once __DIR__ . '/class-uca.php';
use Profile\Uca\Uca;

require_once __DIR__ . '/class-mediauca.php';
use Profile\Uca\MediaUca;

require_once __DIR__ . '/config.php';
use const Profile\Config\PROFILE_DEFAULT_CA_SERVER_HOSTNAME;
use const Profile\Config\PROFILE_DEFAULT_CA_SERVER_REQUEST_TIMEOUT;
use const Profile\Config\PROFILE_DEFAULT_CA_TARGET_TYPE;
use const Profile\Config\PROFILE_DEFAULT_CA_TARGET_CSS_SELECTOR;
use const Profile\Config\PROFILE_DEFAULT_CA_TARGET_HTML;
use const Profile\Config\PROFILE_DEFAULT_VIDEO_INTEGRITY_MAX_BYTES;

require_once __DIR__ . '/class-casapiauthclient.php';
use Profile\CasApiAuthClient\CasApiAuthClient;

require_once __DIR__ . '/class-casapiauthccsp.php';
use Profile\CasApiAuthClient\CasApiAuthCCSP;

require_once __DIR__ . '/debug.php';
use function Profile\Debug\debug;

require_once __DIR__ . '/url.php';
use function Profile\Url\add_page_query;

require_once __DIR__ . '/ca-storage.php';

require_once __DIR__ . '/exclusion.php';
use function Profile\Exclusion\is_excluded;

require_once __DIR__ . '/issue-status.php';
use function Profile\IssueStatus\record_result;
use function Profile\IssueStatus\record_started;
use function Profile\IssueStatus\restore_failure;

require_once __DIR__ . '/delivery.php';
use function Profile\Delivery\suspend;
use function Profile\Delivery\is_post_excluded;
use const Profile\Delivery\BLOCKED_META;

require_once __DIR__ . '/media-ca.php';
use function Profile\MediaCa\issue_post_media_cas;
use function Profile\MediaCa\is_enabled as is_media_ca_enabled;

/** 投稿への署名処理の初期化
 * transition_post_status について
 * sign_post: 公開への遷移時のみの処理。非公開遷移時は何もしない。
 * private_post: 公開から非公開など公開以外の状態への遷移時の処理。
 */
function init() {
	\add_action( 'transition_post_status', '\Profile\Issue\sign_post', 10, 3 );
	\add_action( 'transition_post_status', '\Profile\Issue\private_post', 20, 3 );
	\add_action( 'before_delete_post', '\Profile\Issue\delete_post', 10, 1 );
	\add_filter( 'wp_generate_attachment_metadata', '\Profile\Issue\update_attachment_integrity_metadata', 10, 2 );
}

/**
 * 投稿への署名
 *
 * @param string   $new_status New post status.
 * @param string   $old_status Old post status.
 * @param \WP_Post $post Post object.
 */
function sign_post( string $new_status, string $old_status, \WP_Post $post ) {
	if ( 'publish' !== $new_status ) {
		debug( "Post status is '{$new_status}', not 'publish'. Skipping CA signing." );
		return;
	}

	$result = issue_post( $post );
	debug( "Post ID {$post->ID}: CA issuance result ({$result['status']}): {$result['message']}" );
}

/**
 * 投稿一件分の Content Attestation を発行する。
 *
 * @param \WP_Post $post 投稿オブジェクト.
 * @param bool     $only_missing 既存 CAS がある場合は発行をスキップするか.
 * @return array{status: 'success'|'skipped'|'failed', message: string, warning?: string} 発行結果. 発行に成功しても、署名対象から外した動画や発行できなかった単体の CA があれば warning を含む.
 */
function issue_post( \WP_Post $post, bool $only_missing = false ): array {
	// 通常発行と一括発行を、同じ記事単位のロックで直列化する。
	global $wpdb;
	$lock = hash( 'sha256', DB_NAME . ':' . $wpdb->prefix . ':ca:' . $post->ID );
	// phpcs:ignore WordPress.DB.DirectDatabaseQuery -- DB接続単位の排他ロック。結果はキャッシュしない。
	$acquired = $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 0)', $lock ) );
	if ( 1 !== (int) $acquired ) {
		suspend( $post->ID, true );
		debug( "Post ID {$post->ID}: concurrent CA issuance; delivery remains suspended until a later successful update." );
		return record_result(
			$post->ID,
			array(
				'status'  => 'failed',
				'message' => '別の処理がこの記事のCAを発行中です。完了後に再試行してください。',
			)
		);
	}
	try {
		// 失敗を記事の編集画面で通知できるよう、公開時・一括発行のどちらの結果も記録する。
		return record_result( $post->ID, sign_published_post( $post, $only_missing ) );
	} finally {
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery -- 必ず取得した接続のロックを解放する。
		$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
	}
}

/**
 * 排他ロック取得後に、全ページのCAを発行して配信を再開する。
 *
 * @param \WP_Post $post 投稿オブジェクト。
 * @param bool     $only_missing 既存CASがある場合は発行をスキップするか。
 * @return array{status: 'success'|'skipped'|'failed', message: string, warning?: string} 発行結果。
 */
function sign_published_post( \WP_Post $post, bool $only_missing = false ): array {
	$signed_post = $post->to_array();
	try {
		if ( 'publish' !== $post->post_status ) {
			debug( "Post ID {$post->ID}: post status is '{$post->post_status}', not 'publish'." );
			return array(
				'status'  => 'skipped',
				'message' => '投稿が公開状態ではないため、CA発行をスキップしました。',
			);
		}

		// 記事の代表 URL で判定し、分割ページもまとめて除外する。ここでは
		// 画像処理や CA サーバーへの接続をまだ行わない。
		$rules = \get_option( 'profile_ca_excluded_urls', array() );
		$url   = \get_permalink( $post );
		if ( ! is_array( $rules ) || ! is_string( $url ) || '' === $url ) {
			suspend( $post->ID );
			debug( "Post ID {$post->ID}: CA issuance stopped because the public URL or exclusion settings are unavailable." );
			return array(
				'status'  => 'failed',
				'message' => '公開URLまたはCA除外設定を確認できないため、CA発行を中止しました。',
			);
		}

		try {
			if ( is_excluded( $url, $rules ) ) {
				suspend( $post->ID );
				debug( "Post ID {$post->ID}: CA issuance skipped by URL exclusion rules. Existing CAS preserved." );
				return array(
					'status'  => 'skipped',
					'message' => '除外対象のURLのためスキップしました。',
				);
			}
		} catch ( \InvalidArgumentException $error ) {
			suspend( $post->ID );
			debug( "Post ID {$post->ID}: CA issuance stopped because URL exclusion could not be evaluated: " . $error->getMessage() );
			return array(
				'status'  => 'failed',
				'message' => 'CA除外設定または公開URLを確認できないため、CA発行を中止しました。',
			);
		}

		// 未発行判定と保存時の競合検査には、記事ロック取得後の同じDB値を使う。
		$initial_cas = $only_missing ? read_ca_snapshot( $post->ID ) : null;
		if ( $only_missing && is_array( $initial_cas ) && 1 === count( $initial_cas ) && has_cas_value( \maybe_unserialize( $initial_cas[0]['meta_value'] ) ) ) {
			debug( "Post ID {$post->ID}: CA issuance skipped because an existing non-empty CAS was found." );
			return array(
				'status'  => 'skipped',
				'message' => '発行済みのためスキップしました。',
			);
		}

		// 実行時間の超過などで PHP が強制終了すると以降の結果を記録できないため、配信を止める前に未完了として記録する。
		$previous_failure = record_started( $post->ID );

		// 再発行が失敗した場合も、更新前のCAを配信しない。保存済みCA自体は保持する。
		if ( ! suspend( $post->ID, true ) ) {
			debug( "Post ID {$post->ID}: could not suspend CA delivery before issuance." );
			return array(
				'status'  => 'failed',
				'message' => 'CAの配信を停止できないため、CA発行を中止しました。',
			);
		}
		// 発行中に作られた新しい停止状態を解除しないよう、開始時のトークンを保持する。
		$blocked_token = \get_post_meta( $post->ID, BLOCKED_META, true );

		if ( ! $only_missing ) {
			$initial_cas = read_ca_snapshot( $post->ID );
		}
		if ( null === $initial_cas ) {
			debug( "Post ID {$post->ID}: CA issuance stopped because the saved CA query failed." );
			return array(
				'status'  => 'failed',
				'message' => '保存済みのCAをデータベースから読み取れなかったため、CA発行を中止しました。',
			);
		}
		if ( count( $initial_cas ) > 1 ) {
			debug( "Post ID {$post->ID}: CA issuance stopped because duplicate CA metadata rows were found." );
			return array(
				'status'  => 'failed',
				'message' => '同じ記事のCA保存レコードが複数あるため、CA発行を中止しました。',
			);
		}
		$initial_state = array(
			'status'       => $post->post_status,
			'content'      => $post->post_content,
			'title'        => $post->post_title,
			'excerpt'      => $post->post_excerpt,
			'author'       => $post->post_author,
			'date'         => $post->post_date,
			'modified'     => $post->post_modified,
			'modified_gmt' => $post->post_modified_gmt,
			'permalink'    => $url,
		);

		$oversized_videos = array();
		foreach ( collect_media_attachment_ids( $post ) as $attachment_id ) {
			$metadata = \wp_get_attachment_metadata( $attachment_id );
			if ( ! \is_array( $metadata ) ) {
				debug( "Post ID {$post->ID}: attachment ID {$attachment_id} has no metadata, skipping integrity update" );
				continue;
			}
			update_attachment_integrity_metadata( $metadata, $attachment_id );
			$oversized_video = oversized_video( $metadata, $attachment_id );
			if ( null !== $oversized_video ) {
				$oversized_videos[] = $oversized_video;
			}
		}

		$admin_secret = \get_option( 'profile_ca_server_admin_secret' );
		$issuer_id    = \get_option( 'profile_ca_issuer_id' );

		if ( ! is_string( $admin_secret ) || '' === $admin_secret || ! is_string( $issuer_id ) || '' === $issuer_id ) {
			debug( 'Missing required CA server configuration (admin_secret or issuer_id)' );
			return array(
				'status'  => 'failed',
				'message' => 'CAサーバーの設定が不足しているため、CAを発行できません。',
			);
		}

		// 更新対象の CA ID は、記事ロック取得後に読んだ保存値からページごとに取り出す。
		$saved_cas = 1 === count( $initial_cas ) ? \maybe_unserialize( $initial_cas[0]['meta_value'] ) : null;
		$uca_list  = create_uca_list( $post, $issuer_id, $saved_cas );

		if ( empty( $uca_list ) ) {
			debug( "No UCA generated for post ID: {$post->ID}. Skipping CA issuance, preserving saved CAS and keeping delivery suspended." );
			return array(
				'status'  => 'failed',
				'message' => '署名対象のデータを作成できなかったため、CAを発行できません。',
			);
		}

		$post_cas = array();

		foreach ( $uca_list as $page => $uca ) {
			++$page;

			if ( defined( 'WP_DEBUG' ) && WP_DEBUG ) {
				require_once ABSPATH . 'wp-admin/includes/file.php';

				if ( \WP_Filesystem() ) {
					global $wp_filesystem;

					$wp_filesystem->put_contents( \get_temp_dir() . "/profile-test-snapshots/{$post->ID}.{$page}.snapshot.json", $uca->to_json() );
				}
			}

			$cas = issue_ca( $uca, $admin_secret );
			if ( ! is_nonempty_ca_array( $cas ) ) {
				debug( "Failed to issue a non-empty CA for post ID: {$post->ID}, page: {$page}" );
				return array(
					'status'  => 'failed',
					'message' => 'CAサーバーから有効な発行結果を取得できなかったため、既存のCAを保持しました。',
				);
			}

			$post_cas[] = $cas;
		}

		// 本文保存は記事ロックの外で行われるため、全投稿状態と配信停止トークンを再確認する。
		\clean_post_cache( $post->ID );
		$current_post = \get_post( $post->ID );
		if ( ! $current_post instanceof \WP_Post || $current_post->to_array() !== $signed_post || \get_post_meta( $post->ID, BLOCKED_META, true ) !== $blocked_token ) {
			return array(
				'status'  => 'failed',
				'message' => '発行中に記事または配信停止状態が変更されたため、CAを保存しませんでした。',
			);
		}

		if ( ! store_post_cas( $post->ID, $initial_state, $initial_cas, $post_cas ) ) {
			debug( "Post ID {$post->ID}: CA storage failed or the post changed while issuing CA." );
			return array(
				'status'  => 'failed',
				'message' => '発行中の変更または保存エラーのため、CAを保存できませんでした。再試行してください。',
			);
		}

		try {
			if ( is_post_excluded( $post ) ) {
				suspend( $post->ID );
				// スキップでは結果を記録しないため、未完了の記録を発行前の状態に戻す。
				restore_failure( $post->ID, $previous_failure );
				return array(
					'status'  => 'skipped',
					'message' => '除外対象のURLのため、CAの配信を停止しました。',
				);
			}
		} catch ( \InvalidArgumentException $error ) {
			suspend( $post->ID );
			return array(
				'status'  => 'failed',
				'message' => 'CA除外設定または公開URLを確認できないため、CAの配信を停止しました。',
			);
		}
		if ( $blocked_token ) {
			\delete_post_meta( $post->ID, BLOCKED_META, $blocked_token );
		}

		$oversized_warning = $oversized_videos ? 'サイズの上限を超えた動画を、署名の対象に含めていません：' . implode( '、', array_map( '\Profile\Issue\describe_oversized_video', $oversized_videos ) ) : '';
		$success_result    = static function ( string $media_warning = '' ) use ( $oversized_warning ): array {
			$warning = $media_warning . $oversized_warning;
			$result  = array(
				'status'  => 'success',
				'message' => 'CAを発行しました。',
			);
			return '' === $warning ? $result : $result + array( 'warning' => $warning );
		};

		// 記事の CA は保存して配信を再開したため、単体の CA の処理中に PHP が強制終了しても、記事の CA が未完了とは表示しないよう先に記録する.
		record_result( $post->ID, $success_result( is_media_ca_enabled() ? '画像・動画の単体のCAの発行が完了していません。この記事を更新すると、あらためて発行します。' : '' ) );

		// 画像・動画の単体の CA の失敗では、発行・配信を始めた記事の CA を失敗扱いにしない.
		try {
			$media_failed = issue_post_media_cas( $uca_list, $post_cas );
		} catch ( \Throwable $error ) {
			debug( "Post ID {$post->ID}: media CA issuance failed with an unexpected error: " . $error->getMessage() );
			$media_failed = -1;
		}
		return $success_result( 0 === $media_failed ? '' : '画像・動画の単体のCAの一部を発行できませんでした。この記事を更新すると、あらためて発行します。' );
	} catch ( \Throwable $error ) {
		debug( "Post ID {$post->ID}: CA issuance failed with an unexpected error: " . $error->getMessage() );
		return array(
			'status'  => 'failed',
			'message' => 'CA発行中にエラーが発生しました。',
		);
	}
}

/**
 * 投稿が公開状態から非公開状態になった場合
 *
 * @param string   $new_status New post status.
 * @param string   $old_status Old post status.
 * @param \WP_Post $post Post object.
 */
function private_post( string $new_status, string $old_status, \WP_Post $post ) {
	if ( 'publish' === $old_status && 'publish' !== $new_status ) {
		$admin_secret = \get_option( 'profile_ca_server_admin_secret' );
		if ( ! $admin_secret ) {
			debug( 'Missing CA server admin secret for deletion' );
			return;
		}
		delete_ca( $admin_secret, $post );
		\delete_post_meta( $post->ID, '_profile_post_cas' );
	}
}

/**
 * 投稿が削除された場合
 *
 * @param int $post_id Post ID.
 */
function delete_post( int $post_id ) {
	$post = \get_post( $post_id );
	if ( ! $post ) {
		debug( "Post not found for ID: {$post_id}" );
		return;
	}

	$admin_secret = \get_option( 'profile_ca_server_admin_secret' );
	if ( ! $admin_secret ) {
		debug( 'Missing CA server admin secret for deletion' );
		return;
	}
	delete_ca( $admin_secret, $post );
}

/**
 * 投稿の画像と動画の添付ファイル ID の一覧
 *
 * 投稿に添付された画像を返す get_attached_media() だけでは、他の投稿に添付された画像を再利用した場合などを取得できないため、
 * 本文の画像ブロックと動画ブロックが参照する添付ファイル ID も含める。
 * 動画は、本文で使っていない動画のファイル全体のハッシュ計算を避けるため、動画ブロックが参照するものだけを含める。
 *
 * @param \WP_Post $post Post object.
 * @return list<int> 添付ファイル ID の一覧
 */
function collect_media_attachment_ids( \WP_Post $post ): array {
	$ids = array();

	foreach ( \get_attached_media( 'image', $post->ID ) as $attachment ) {
		$ids[] = (int) $attachment->ID;
	}

	$ids = \array_merge( $ids, media_block_attachment_ids( \parse_blocks( $post->post_content ) ) );

	return \array_values( \array_unique( $ids ) );
}

/**
 * 画像ブロックと動画ブロックが参照する添付ファイル ID の一覧
 *
 * @param array $blocks parse_blocks() の結果
 * @return list<int> 添付ファイル ID の一覧
 */
function media_block_attachment_ids( array $blocks ): array {
	$ids = array();

	foreach ( $blocks as $block ) {
		if ( \in_array( $block['blockName'] ?? null, array( 'core/image', 'core/video' ), true ) && isset( $block['attrs']['id'] ) && (int) $block['attrs']['id'] > 0 ) {
			$ids[] = (int) $block['attrs']['id'];
		}
		if ( ! empty( $block['innerBlocks'] ) ) {
			$ids = \array_merge( $ids, media_block_attachment_ids( $block['innerBlocks'] ) );
		}
	}

	return $ids;
}

/**
 * 添付ファイルの整合性メタデータの更新
 *
 * 画像と動画以外の添付ファイルは対象外とする。ハッシュ値を計算できなかったサイズは保存しない。
 * 1 つも計算できなかった場合と、動画のファイルサイズが上限を超える場合はメタデータを削除する。
 *
 * @param array $metadata Attachment metadata.
 * @param int   $attachment_id Attachment ID.
 * @return array Attachment metadata.
 */
function update_attachment_integrity_metadata( array $metadata, int $attachment_id ): array {
	// PDF などのファイル全体のハッシュ計算を避けるため、画像と動画の添付ファイルのみを対象とする. 記事で使われているかどうかは判定しない.
	$is_image = \wp_attachment_is_image( $attachment_id );
	if ( ! $is_image && ! \wp_attachment_is( 'video', $attachment_id ) ) {
		return $metadata;
	}

	$original_file = attachment_original_file( $metadata, $attachment_id );
	$integrity     = array();

	if ( null === $original_file ) {
		debug( "Attachment ID {$attachment_id}: original file path could not be determined, skipping integrity update" );
		\delete_post_meta( $attachment_id, '_profile_attachment_integrity' );
		return $metadata;
	}

	$oversized_video = oversized_video( $metadata, $attachment_id );
	if ( null !== $oversized_video ) {
		debug( "Attachment ID {$attachment_id}: video file size ({$oversized_video['bytes']} bytes) exceeds the limit ({$oversized_video['max_bytes']} bytes), skipping integrity calculation ({$original_file})" );
		\delete_post_meta( $attachment_id, '_profile_attachment_integrity' );
		return $metadata;
	}

	// 'full' はオリジナルのファイル
	$files = array( 'full' => $original_file );

	// 動画はサイズ違いを持たないため、オリジナルのファイルだけを計算する.
	$sizes = $is_image && isset( $metadata['sizes'] ) && \is_array( $metadata['sizes'] ) ? $metadata['sizes'] : array();
	foreach ( $sizes as $size => $data ) {
		if ( ! isset( $data['file'] ) ) {
			debug( "Size '{$size}' has no file data for attachment ID: {$attachment_id}" );
			continue;
		}

		$files[ $size ] = \dirname( $original_file ) . "/{$data['file']}";
	}

	foreach ( $files as $size => $file ) {
		$value = create_integrity( $file );
		if ( null === $value ) {
			debug( "Attachment ID {$attachment_id}: failed to compute integrity for size '{$size}' ({$file})" );
			continue;
		}
		$integrity[ $size ] = $value;
	}

	if ( empty( $integrity ) ) {
		\delete_post_meta( $attachment_id, '_profile_attachment_integrity' );
		return $metadata;
	}

	\update_post_meta( $attachment_id, '_profile_attachment_integrity', $integrity );

	return $metadata;
}

/**
 * 動画の Integrity を計算するファイルサイズの上限
 *
 * 適切な上限はサーバーの性能や時間制限によって変わるため、初期値は無制限とする。
 * サイト全体の値は wp-config.php の定数 PROFILE_VIDEO_INTEGRITY_MAX_BYTES で、動画ごとの値はフィルターで変更できる。
 *
 * @param int $attachment_id Attachment ID.
 * @return int 上限 (バイト)。0 は無制限
 */
function video_integrity_max_bytes( int $attachment_id ): int {
	$max_bytes = \defined( 'PROFILE_VIDEO_INTEGRITY_MAX_BYTES' ) ? \constant( 'PROFILE_VIDEO_INTEGRITY_MAX_BYTES' ) : PROFILE_DEFAULT_VIDEO_INTEGRITY_MAX_BYTES;

	/**
	 * 動画の Integrity を計算するファイルサイズの上限を変更する
	 *
	 * @param int $max_bytes 上限 (バイト)。0 は無制限
	 * @param int $attachment_id 動画の添付ファイル ID
	 */
	return \max( 0, (int) \apply_filters( 'profile_video_integrity_max_bytes', $max_bytes, $attachment_id ) );
}

/**
 * ファイルサイズの上限を超える動画の情報
 *
 * @param array $metadata Attachment metadata.
 * @param int   $attachment_id Attachment ID.
 * @return ?array{name: string, bytes: int, max_bytes: int} 動画以外、上限以下、またはサイズを取得できない場合は null
 */
function oversized_video( array $metadata, int $attachment_id ): ?array {
	if ( ! \wp_attachment_is( 'video', $attachment_id ) ) {
		return null;
	}

	$max_bytes = video_integrity_max_bytes( $attachment_id );
	$file      = 0 === $max_bytes ? null : attachment_original_file( $metadata, $attachment_id );
	if ( null === $file || ! \is_file( $file ) ) {
		return null;
	}

	$bytes = \filesize( $file );
	if ( false === $bytes || $bytes <= $max_bytes ) {
		return null;
	}

	return array(
		'name'      => \wp_basename( $file ),
		'bytes'     => $bytes,
		'max_bytes' => $max_bytes,
	);
}

/**
 * 上限を超えた動画の、編集画面に表示する説明
 *
 * @param array{name: string, bytes: int, max_bytes: int} $video oversized_video() の結果
 * @return string ファイル名とサイズ
 */
function describe_oversized_video( array $video ): string {
	return \sprintf( '%s（%s、上限 %s）', $video['name'], \size_format( $video['bytes'], 1 ), \size_format( $video['max_bytes'], 1 ) );
}

/**
 * 添付ファイルのオリジナル画像のファイルパス
 *
 * アップロード先の変更 (UPLOADS 定数や upload_path オプション) やマルチサイトにも対応するため、
 * get_attached_file() で解決する。
 *
 * @param array $metadata Attachment metadata.
 * @param int   $attachment_id Attachment ID.
 * @return ?string ファイルパス。解決できない場合は null
 */
function attachment_original_file( array $metadata, int $attachment_id ): ?string {
	$file = \get_attached_file( $attachment_id );
	if ( \is_string( $file ) && '' !== $file ) {
		return $file;
	}

	// wp_generate_attachment_metadata フィルターの時点で _wp_attached_file が無い場合に備え、メタデータから解決する.
	if ( isset( $metadata['file'] ) && \is_string( $metadata['file'] ) && '' !== $metadata['file'] ) {
		$uploads = \wp_get_upload_dir();
		return \path_join( $uploads['basedir'], $metadata['file'] );
	}

	return null;
}

/**
 * JWT のペイロードを取り出す。署名は検証しない。
 *
 * @param string $jwt JWT
 * @param string $caller ログに出す呼び出し元の名前
 * @return ?array ペイロード (取り出せなければ null)
 */
function jwt_payload( string $jwt, string $caller = 'jwt_payload' ): ?array {
	if ( '' === $jwt ) {
		debug( "{$caller}: empty JWT string" );
		return null;
	}

	$parts = explode( '.', $jwt );
	if ( count( $parts ) !== 3 ) {
		debug( "{$caller}: invalid JWT format (expected 3 parts)" );
		return null;
	}

	$payload_encoded = $parts[1];
	$base64          = strtr( $payload_encoded, '-_', '+/' );
	$padding         = strlen( $base64 ) % 4;
	if ( $padding > 0 ) {
		$base64 .= str_repeat( '=', 4 - $padding );
	}

	// phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
	$payload_json = \base64_decode( $base64, true );
	if ( false === $payload_json ) {
		debug( "{$caller}: base64_decode failed" );
		return null;
	}

	$payload = json_decode( $payload_json, true );
	if ( ! is_array( $payload ) ) {
		debug( "{$caller}: json_decode failed (not an array)" );
		return null;
	}

	return $payload;
}

/**
 * JWTを受け取り、CA ID を返す関数。
 *
 * @param string $jwt JWT
 * @return string CA ID
 */
function extract_uuid_from_jwt( string $jwt ) {
	$payload = jwt_payload( $jwt, 'extract_uuid_from_jwt' );
	if ( null === $payload ) {
		return false;
	}

	if (
		! isset( $payload['credentialSubject'] ) ||
		! is_array( $payload['credentialSubject'] ) ||
		! isset( $payload['credentialSubject']['id'] ) ||
		! is_string( $payload['credentialSubject']['id'] ) ||
		'' === $payload['credentialSubject']['id']
	) {
		debug( 'extract_uuid_from_jwt: credentialSubject.id not found' );
		return false;
	}

	return $payload['credentialSubject']['id'];
}

/**
 * 保存済み CAS から、全ページの CA ID を取り出す。
 *
 * CA ID を取り出せないページは含めない。
 *
 * @param mixed $post_cas 保存済みの投稿 CAS.
 * @return list<string> CA ID の一覧 (ページ順、重複なし)
 */
function extract_cas_uuids( mixed $post_cas ): array {
	$pages = is_array( $post_cas ) && is_array( $post_cas[0] ?? null ) ? count( $post_cas ) : 1;
	$uuids = array();
	for ( $page = 1; $page <= $pages; ++$page ) {
		$uuid = extract_page_uuid( $post_cas, $page );
		if ( false !== $uuid && ! in_array( $uuid, $uuids, true ) ) {
			$uuids[] = $uuid;
		}
	}
	return $uuids;
}

/**
 * 保存済み CAS から、指定したページの CA ID を取り出す。
 *
 * 保存形式は、ページごとの CAS の配列、単一の CAS (JWT の配列)、
 * 旧形式の JWT 文字列のいずれか。
 *
 * @param mixed $post_cas 保存済みの投稿 CAS.
 * @param int   $page ページ番号 (1 始まり).
 * @return string|false CA ID (取得できなければ false)
 */
function extract_page_uuid( mixed $post_cas, int $page ): string|false {
	if ( is_array( $post_cas ) && is_array( $post_cas[0] ?? null ) ) {
		$cas = $post_cas[ $page - 1 ] ?? null;
	} else {
		// ページ分割前の形式は 1 ページ目の CAS として扱う.
		$cas = 1 === $page ? $post_cas : null;
	}

	if ( is_array( $cas ) && isset( $cas[0] ) && is_string( $cas[0] ) ) {
		return extract_uuid_from_jwt( $cas[0] );
	}
	if ( is_string( $cas ) ) {
		return extract_uuid_from_jwt( $cas );
	}
	return false;
}

/**
 * Integrity の計算
 *
 * @param string $file ファイルパス
 * @return ?string Integrity Metadata。ファイルを読み込めない場合は null
 */
function create_integrity( string $file ): ?string {
	$alg = 'sha256';
	if ( ! \is_file( $file ) || ! \is_readable( $file ) ) {
		return null;
	}
	$hash = \hash_file( $alg, $file, true );
	if ( false === $hash || '' === $hash ) {
		return null;
	}
	// phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
	$val = \base64_encode( $hash );
	return "{$alg}-{$val}";
}

/**
 * 有効な Integrity Metadata の一覧
 *
 * 以前のバージョンで保存された、ハッシュ値が空の値 (例: "sha256-") などを除外する。
 *
 * @param mixed $integrity _profile_attachment_integrity メタデータ
 * @return list<string> 有効な Integrity Metadata の一覧
 */
function valid_integrity_values( mixed $integrity ): array {
	if ( ! \is_array( $integrity ) ) {
		return array();
	}

	$valid = array();
	foreach ( $integrity as $value ) {
		if ( \is_string( $value ) && \preg_match( '/^sha(256|384|512)-[A-Za-z0-9+\/]+={0,2}$/', $value ) ) {
			$valid[] = $value;
		}
	}

	return $valid;
}

/**
 * 未署名 Content Attestation の一覧の作成
 *
 * @param \WP_Post $post Post object.
 * @param string   $issuer_id CA 発行者 ID
 * @param mixed    $saved_cas (optional) 保存済みの投稿 CAS。各ページの CA ID を更新対象として指定する。
 * @return list<Uca> 未署名 Content Attestation の一覧
 */
function create_uca_list( \WP_Post $post, string $issuer_id, mixed $saved_cas = null ): array {
	global $wp_rewrite;

	/**
	 * 未署名 Content Attestation の一覧
	 *
	 * @var list<Uca>
	 */
	$uca_list = array();

	$postdata = \generate_postdata( $post );

	if ( ! $postdata ) {
		debug( "Failed to generate postdata for post ID: {$post->ID}" );
		return $uca_list;
	}

	$pages = prepare_post_pages( $postdata['pages'], $post->ID, $post->post_content );
	if ( false === $pages ) {
		// 一部のページだけを発行すると CAS のページ番号がずれるため、投稿全体を中止する.
		return array();
	}
	$title = \esc_html( \get_the_title( $post ) );

	foreach ( $pages as $page => $content ) {
		++$page;

		$content            = \apply_filters( 'the_content', $content );
		$html               = content_to_html( $content, \get_option( 'profile_ca_target_html', PROFILE_DEFAULT_CA_TARGET_HTML ), $title );
		$external_resources = external_resources_from_html( $html, EXTERNAL_RESOURCE_XPATH );

		$images_without_integrity = find_images_without_integrity( $html );
		if ( ! empty( $images_without_integrity ) ) {
			debug( "Post ID {$post->ID}, page {$page}: image(s) with missing or invalid integrity (the image block has no attachment ID, or the image file could not be read): " . implode( ', ', $images_without_integrity ) );
		}
		$videos_without_integrity = find_videos_without_integrity( $html );
		if ( ! empty( $videos_without_integrity ) ) {
			debug( "Post ID {$post->ID}, page {$page}: video(s) with missing or invalid integrity (the video block has no attachment ID, the video file could not be read, or it exceeds the size limit): " . implode( ', ', $videos_without_integrity ) );
		}

		if ( defined( 'WP_DEBUG' ) && WP_DEBUG ) {
			require_once ABSPATH . 'wp-admin/includes/file.php';

			if ( \WP_Filesystem() ) {
				global $wp_filesystem;
				$wp_filesystem->put_contents( \get_temp_dir() . "/profile-test-snapshots/{$post->ID}.{$page}.snapshot.html", $html );
			}
		}

		$uri       = $post->guid;
		$permalink = \get_permalink( $post );

		if ( $page > 1 ) {
			$uri = add_page_query( $uri, $page );

			// ページのパーマリンクの形式は設定によって異なる.
			if ( $wp_rewrite->using_permalinks() ) {
				$permalink .= $wp_rewrite->use_trailing_slashes ? '' : '/';
				$permalink .= \user_trailingslashit( $page );
			} else {
				$permalink = add_page_query( $permalink, $page );
			}
		}

		$locale = \str_replace( '_', '-', \get_locale() );
		$uuid   = null === $saved_cas ? false : extract_page_uuid( $saved_cas, $page );
		$uuid   = false === $uuid ? null : $uuid;

		$uca = new Uca(
			issuer: $issuer_id,
			subject: $uuid,
			url: $permalink,
			locale: $locale,
			html: $html,
			target_type: \get_option( 'profile_ca_target_type', PROFILE_DEFAULT_CA_TARGET_TYPE ),
			target_css_selector: \get_option( 'profile_ca_target_css_selector', PROFILE_DEFAULT_CA_TARGET_CSS_SELECTOR ),
			external_resources: $external_resources,
			headline: $post->post_title,
			description: \has_excerpt( $post ) ? \get_the_excerpt( $post ) : '',
			image: \has_post_thumbnail( $post ) ? \get_the_post_thumbnail_url( $post ) : null,
			author: \get_the_author_meta( 'display_name', $post->post_author ),
			date_published: \get_the_date( \DateTimeInterface::RFC3339, $post ),
			date_modified: \get_the_modified_date( \DateTimeInterface::RFC3339, $post ),
		);

		\array_push( $uca_list, $uca );
	}

	return $uca_list;
}

/**
 * WordPress post contentからHTMLへの変換
 *
 * @param string $content WordPress post content
 * @param string $template テンプレート (%TITLE% を置換、%CONTENT% を置換)
 * @param string $title 投稿タイトル
 * @return string HTML
 */
function content_to_html( string $content, string $template, string $title = '' ): string {
	return \strtr(
		$template,
		array(
			'%TITLE%'   => $title,
			'%CONTENT%' => $content,
		)
	);
}

/**
 * フィルター適用前に全ページの more タグを展開する.
 *
 * @param array  $pages 改ページで分割済みの本文 (0 始まりのリスト)
 * @param int    $post_id 投稿 ID
 * @param string $post_content 投稿全体の本文
 * @return list<string>|false 展開後の全ページ、失敗時は false
 */
function prepare_post_pages( array $pages, int $post_id, string $post_content ): array|false {
	// WordPress 本体と同様、noteaser が後続ページにあっても先頭ページの導入文を非表示にする.
	$has_noteaser = \str_contains( $post_content, '<!--noteaser-->' );
	foreach ( $pages as $index => $content ) {
		$content = expand_more_tag( $content, $post_id, 0 === $index && $has_noteaser );
		if ( false === $content ) {
			$page = $index + 1;
			debug( "Failed to expand more tag for post ID: {$post_id}, page: {$page}. Skipping CA issuance for this post." );
			return false;
		}
		$pages[ $index ] = $content;
	}
	return $pages;
}

/**
 * 個別記事の表示に合わせて more タグを展開する.
 *
 * WordPress の get_the_content() は閲覧中のページや more フラグに依存するため、
 * 保存時にはページごとの本文に対して個別記事用の処理を行う.
 *
 * @see https://developer.wordpress.org/reference/functions/get_the_content/
 * @param string $content 改ページで分割済みの本文
 * @param int    $post_id 投稿 ID
 * @param bool   $strip_teaser 導入文を非表示にするか
 * @return string|false more タグ展開後の本文 (the_content フィルター適用前)、正規表現エラー時は false
 */
function expand_more_tag( string $content, int $post_id, bool $strip_teaser = false ): string|false {
	// WordPress 本体の get_the_content() と同じパターンに合わせ、冗長な量指定子も維持する.
	$matched = \preg_match( '/<!--more(.*?)?-->/', $content, $matches );
	if ( false === $matched ) {
		return false;
	}
	if ( 0 === $matched ) {
		return $content;
	}

	// 分割後に不完全な more ブロックが残らないよう、ブロックの区切りを取り除く.
	// WordPress 本体に合わせ、複数行にわたるブロック属性にはマッチさせない.
	$content = \preg_replace( '/<!-- \/?wp:more(.*?) -->/', '', $content );
	if ( null === $content ) {
		return false;
	}
	$parts  = \explode( $matches[0], $content, 2 );
	$teaser = $strip_teaser ? '' : $parts[0];
	// 壊れた wp:more ブロックの区切りに含まれる more タグが、一緒に除去される場合がある.
	// WordPress 本体と同様、分割できなかった場合はアンカーを挿入しない.
	// noteaser 指定時に本文が空になる場合も、WordPress 本体の表示結果に合わせる.
	if ( \count( $parts ) < 2 ) {
		return $teaser;
	}

	return $teaser . '<span id="more-' . $post_id . '"></span>' . $parts[1];
}

/**
 * HTMLから外部リソースのIntegrityを取得
 *
 * 要素に添付ファイル ID を表すクラス (img 要素は `wp-image-{添付ID}`、video 要素は `wp-video-{添付ID}`) があれば、
 * その要素を特定する CSS セレクターも返す。
 *
 * @link https://docs.originator-profile.org/ja/opb/content-integrity-descriptor/external-resource/
 *
 * @param string $html HTML
 * @param string $xpath_query XPathクエリ
 * @return list<array{integrity: string, css_selector?: string}> 外部リソースのIntegrityとCSSセレクターの一覧
 */
function external_resources_from_html( string $html, string $xpath_query ): array {
	$document = new \DOMDocument();
	$document->loadHTML( $html );
	$xpath     = new \DOMXpath( $document );
	$elements  = $xpath->query( $xpath_query );
	$resources = array();

	if ( $elements ) {
		foreach ( $elements as $element ) {
			$integrity = $element->getAttribute( 'integrity' );
			if ( ! $integrity ) {
				continue;
			}

			$resource     = array( 'integrity' => $integrity );
			$css_selector = attachment_css_selector( $element );
			if ( null !== $css_selector ) {
				$resource['css_selector'] = $css_selector;
			}
			array_push( $resources, $resource );
		}
	} else {
		debug( "No external resources found matching Xpath query: {$xpath_query}" );
	}

	return $resources;
}

/**
 * 添付ファイル ID を表すクラスから、要素を特定する CSS セレクターを求める
 *
 * @param \DOMElement $element img 要素または video 要素
 * @return ?string CSS セレクター (例: `img.wp-image-123`、`video.wp-video-456`)。求められない場合は null
 */
function attachment_css_selector( \DOMElement $element ): ?string {
	// phpcs:ignore WordPress.NamingConventions.ValidVariableName.UsedPropertyNotSnakeCase -- DOMElement のプロパティ名.
	$tag    = \strtolower( $element->nodeName );
	$prefix = ATTACHMENT_CLASS_PREFIXES[ $tag ] ?? null;
	if ( null === $prefix ) {
		return null;
	}

	if ( ! preg_match( '/(?:^|\s)' . preg_quote( $prefix, '/' ) . '(\d+)(?:\s|$)/', $element->getAttribute( 'class' ), $matches ) ) {
		return null;
	}

	return "{$tag}.{$prefix}{$matches[1]}";
}

/**
 * 署名対象HTMLの中で、Integrityが付与されていない、または壊れている画像のsrc一覧を取得
 *
 * 画像ブロックに添付ファイル ID が無い画像や、画像ファイルを読み込めずハッシュ値を計算できなかった画像は
 * Integrityメタデータが無いため、この一覧に含まれる。
 *
 * @param string $html HTML
 * @return array<string> Integrityが付与されていない、または壊れている画像のsrc一覧
 */
function find_images_without_integrity( string $html ): array {
	return find_elements_without_integrity( $html, WP_BLOCK_IMAGE_XPATH );
}

/**
 * 署名対象HTMLの中で、Integrityが付与されていない、または壊れている動画のsrc一覧を取得
 *
 * 動画ブロックに添付ファイル ID が無い動画や、動画ファイルを読み込めない・サイズの上限を超えるためハッシュ値を計算しなかった動画は
 * Integrityメタデータが無いため、この一覧に含まれる。
 *
 * @param string $html HTML
 * @return array<string> Integrityが付与されていない、または壊れている動画のsrc一覧
 */
function find_videos_without_integrity( string $html ): array {
	return find_elements_without_integrity( $html, WP_BLOCK_VIDEO_XPATH );
}

/**
 * 署名対象HTMLの中で、Integrityが付与されていない、または壊れている要素のsrc一覧を取得
 *
 * @param string $html HTML
 * @param string $xpath_query 対象の要素を選択する XPath クエリ
 * @return array<string> Integrityが付与されていない、または壊れている要素のsrc一覧
 */
function find_elements_without_integrity( string $html, string $xpath_query ): array {
	$document = new \DOMDocument();
	$document->loadHTML( $html );
	$xpath    = new \DOMXpath( $document );
	$elements = $xpath->query( $xpath_query );

	$sources = array();

	if ( $elements ) {
		foreach ( $elements as $element ) {
			$integrity = $element->getAttribute( 'integrity' );
			if ( '' === $integrity || preg_match( '/\bsha\d+-(?=\s|$)/', $integrity ) ) {
				array_push( $sources, $element->getAttribute( 'src' ) );
			}
		}
	} else {
		debug( "No elements found matching Xpath query: {$xpath_query}" );
	}

	return $sources;
}

/**
 * Content Attestation サーバーのベース URL を返す
 *
 * @return string ベース URL
 */
function build_ca_base_endpoint(): string {
	$hostname = \get_option( 'profile_ca_server_hostname', PROFILE_DEFAULT_CA_SERVER_HOSTNAME );
	if ( defined( 'WP_DEBUG' ) && WP_DEBUG && 'localhost' === $hostname ) {
		$in_docker = \file_exists( '/.dockerenv' );
		if ( $in_docker ) {
			return 'http://host.docker.internal:8080';
		} else {
			return 'http://localhost:8080';
		}
	}
	return "https://{$hostname}";
}

/**
 * エンドポイントの構築
 *
 * @param string $endpoint_path エンドポイントのパス（例: '/ca' または '/ca/{uuid}'）
 * @return string エンドポイント
 */
function build_ca_endpoint( string $endpoint_path ): string {
	return build_ca_base_endpoint() . $endpoint_path;
}

/**
 * Content Attestation の発行
 *
 * CA ID を指定した更新で、CA サーバーに該当する CA が無い (404) 場合は、
 * CA ID を指定せずに新規登録し直す。CA サーバー側でデータが削除された場合や
 * CA サーバーを切り替えた場合に、記事の更新で CA を発行できなくなるのを防ぐ。
 *
 * @param Uca|MediaUca $uca 未署名 Content Attestation オブジェクト
 * @param string       $admin_secret Content Attestation サーバー認証情報
 * @return mixed 成功した場合は Content Attestation Set、失敗した場合は false
 */
function issue_ca( Uca|MediaUca $uca, string $admin_secret ): mixed {
	$endpoint = build_ca_endpoint( '/ca' );
	$cas      = request_ca( $endpoint, $admin_secret, 'POST', $uca->to_json() );
	if ( ! \is_wp_error( $cas ) ) {
		return $cas;
	}
	if ( null === $uca->subject || ! is_ca_not_found( $cas ) ) {
		return false;
	}

	debug( "CA {$uca->subject} was not found on the CA server. Registering it as a new CA." );
	$new_uca          = clone $uca;
	$new_uca->subject = null;
	$cas              = request_ca( $endpoint, $admin_secret, 'POST', $new_uca->to_json() );
	return \is_wp_error( $cas ) ? false : $cas;
}

/**
 * Content Attestation の削除
 *
 * 分割記事は全ページの CA を削除する。一部のページで削除に失敗しても、残りのページの削除を続ける。
 * CA サーバーに存在しない (404) CA は削除済みとして扱う。
 *
 * @param string   $admin_secret Content Attestation サーバー認証情報
 * @param \WP_Post $post 投稿オブジェクト
 * @return bool 全ページの CA を削除できた (または CA サーバーに存在しなかった) 場合は true
 */
function delete_ca( string $admin_secret, \WP_Post $post ): bool {
	$uuids = extract_cas_uuids( \get_post_meta( $post->ID, '_profile_post_cas', true ) );
	if ( empty( $uuids ) ) {
		debug( "delete_ca: UUID not found for post ID {$post->ID}. Skipping deletion." );
		return false;
	}

	$deleted = true;
	foreach ( $uuids as $uuid ) {
		$result = request_ca( build_ca_endpoint( "/ca/{$uuid}" ), $admin_secret, 'DELETE' );
		if ( \is_wp_error( $result ) ) {
			// CA サーバー側で削除済みの CA は、削除できたものとして扱う.
			if ( is_ca_not_found( $result ) ) {
				debug( "CA {$uuid} for post ID {$post->ID} was already absent on the CA server." );
				continue;
			}
			debug( "Failed to delete CA {$uuid} for post ID {$post->ID}" );
			$deleted = false;
		}
	}
	if ( $deleted ) {
		debug( "Successfully deleted CA for post ID {$post->ID}" );
	}
	return $deleted;
}

/**
 * CA サーバーに該当する CA が無かった (HTTP 404) ことを表すエラーかどうか
 *
 * @param \WP_Error $error request_ca() が返したエラー
 * @return bool HTTP 404 の場合は true
 */
function is_ca_not_found( \WP_Error $error ): bool {
	$data = $error->get_error_data();
	return is_array( $data ) && 404 === ( $data['status'] ?? null );
}

/**
 * Content Attestation サーバーへのリクエスト
 *
 * @param string  $endpoint Content Attestation サーバー CA 登録・更新・削除エンドポイント
 * @param string  $admin_secret Content Attestation サーバー認証情報
 * @param string  $method Content Attestation サーバーへのリクエストメソッド
 * @param ?string $body (optional) Content Attestation サーバーへのリクエストボディ
 * @return mixed 成功した場合はレスポンスボディをデコードした結果または true 、失敗した場合は \WP_Error 。
 *               HTTP エラーの場合は、エラーデータの status に HTTP ステータスコードを持つ
 */
function request_ca( string $endpoint, string $admin_secret, string $method = 'POST', ?string $body = null ): mixed {
	$args = array(
		'method'  => $method,
		'timeout' => PROFILE_DEFAULT_CA_SERVER_REQUEST_TIMEOUT,
		'headers' => array(),
	);

	if ( null !== $body ) {
		$args['headers']['content-type'] = 'application/json';
		$args['body']                    = $body;
	}

	$secret_arr = explode( ':', $admin_secret );
	$username   = $secret_arr[0] ?? '';
	switch ( $username ) {
		case 'OIDC': // OIDCの場合はCA Server認証(OIDC)を行う
			$api_auth = new CasApiAuthClient();
			if ( ! $api_auth->init_oidc( $admin_secret ) ) {
				debug( 'Failed to initialize OIDC client.' );
				return new \WP_Error( 'ca_auth_failed', 'Failed to initialize OIDC client.' );
			}
			$args['headers']['authorization'] = 'Bearer ' . $api_auth->get_api_token();
			break;
		case 'CCSP': // CCSPの場合はCA Server認証(CCSP)を行う
			$api_auth = new CasApiAuthCCSP();
			if ( ! $api_auth->init_ccsp( $admin_secret ) ) {
				debug( 'Failed to initialize CCSP client.' );
				return new \WP_Error( 'ca_auth_failed', 'Failed to initialize CCSP client.' );
			}
			$args['headers']['authorization'] = 'Bearer ' . $api_auth->get_api_token();
			break;
		default: // それ以外の場合は、Basic 認証を使う
			$args['headers']['authorization'] = 'Basic ' . \sodium_bin2base64( $admin_secret, SODIUM_BASE64_VARIANT_ORIGINAL );
			break;
	}
	debug( "Requesting CA server endpoint: {$endpoint} with method: {$method}" );
	$res = \wp_remote_request( $endpoint, $args );
	if ( \is_wp_error( $res ) ) {
		debug( 'Failed to request: ' . $res->get_error_message() );
		return $res;
	}

	$status_code = (int) $res['response']['code'];
	if ( 200 !== $status_code && 204 !== $status_code ) {
		debug( "HTTP {$status_code}: {$res['body']}" );
		return new \WP_Error( 'ca_http_error', (string) $res['body'], array( 'status' => $status_code ) );
	}

	if ( 204 === $status_code ) {
		return true;
	}

	return \json_decode( $res['body'], true );
}
