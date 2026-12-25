<?php
/**
 * 画像・動画の単体の Content Attestation (Image CA / Video CA)
 *
 * 記事の CA の target に含めた画像・動画に、記事の公開・更新時に単体の CA を発行する。
 * 単体の CA は、その画像・動画を掲載した記事のページの CAS に加えて配信する。
 *
 * @link https://docs.originator-profile.org/ja/opb/ca-model/image/
 * @link https://docs.originator-profile.org/ja/opb/ca-model/video/
 */

namespace Profile\MediaCa;

require_once __DIR__ . '/debug.php';
use function Profile\Debug\debug;

require_once __DIR__ . '/class-mediauca.php';
use Profile\Uca\MediaUca;

require_once __DIR__ . '/issue.php';
use function Profile\Issue\build_ca_endpoint;
use function Profile\Issue\extract_uuid_from_jwt;
use function Profile\Issue\is_ca_not_found;
use function Profile\Issue\is_nonempty_ca_array;
use function Profile\Issue\issue_ca;
use function Profile\Issue\jwt_payload;
use function Profile\Issue\request_ca;
use function Profile\Issue\valid_integrity_values;
use const Profile\Issue\ATTACHMENT_CLASS_PREFIXES;

/** 単体の CA を発行するかの設定 ('1' で有効) */
const ENABLED_OPTION = 'profile_ca_media_ca_enabled';

/** 添付ファイルの単体の CAS */
const CAS_META = '_profile_media_cas';

/** 単体の CA の発行に使った内容のハッシュ値 (CA ID を除く) */
const DIGEST_META = '_profile_media_ca_digest';

/** 単体の CA を発行しない添付ファイル ('1' で除外) */
const EXCLUDED_META = '_profile_media_ca_excluded';

/**
 * CA サーバーからの削除が終わっていない単体の CA を記録するオプションの名前の接頭辞
 *
 * 添付ファイルを削除するとメタデータも消えるため、添付ファイルとは別に保存する。
 * 同時に削除しても記録を失わないよう、CA ごとに 1 件のオプションにする。
 */
const PENDING_DELETION_OPTION_PREFIX = 'profile_ca_media_ca_deletion_';

/** 添付ファイルの編集画面の除外フィールドの名前 */
const EXCLUDED_FIELD = 'profile_media_ca_excluded';

/**
 * 記事の CA より、この秒数以上早く有効期限が切れる単体の CA は、内容が同じでも再発行する (1 日)
 *
 * 記事の公開・更新を同じ日に繰り返しても、毎回は再発行しないための猶予。
 */
const REISSUE_MARGIN = 86400;

/** 初期化 */
function init() {
	\add_action( 'attachment_updated', '\Profile\MediaCa\attachment_updated', 10, 1 );
	\add_action( 'delete_attachment', '\Profile\MediaCa\delete_attachment', 10, 1 );
	\add_filter( 'attachment_fields_to_edit', '\Profile\MediaCa\attachment_fields_to_edit', 10, 2 );
	\add_filter( 'attachment_fields_to_save', '\Profile\MediaCa\attachment_fields_to_save', 10, 2 );
}

/**
 * 単体の CA の発行が有効か
 *
 * @return bool 有効なら true
 */
function is_enabled(): bool {
	return '1' === (string) \get_option( ENABLED_OPTION, '0' );
}

/**
 * 添付ファイルを単体の CA の対象から除外しているか
 *
 * @param int $attachment_id 添付ファイル ID
 * @return bool 除外している場合は true
 */
function is_excluded_media( int $attachment_id ): bool {
	return '1' === \get_post_meta( $attachment_id, EXCLUDED_META, true );
}

/**
 * 添付ファイルの CA の credentialSubject の種別
 *
 * @param int $attachment_id 添付ファイル ID
 * @return ?string 'Image' または 'Video'。画像・動画でなければ null
 */
function media_type( int $attachment_id ): ?string {
	if ( \wp_attachment_is_image( $attachment_id ) ) {
		return 'Image';
	}
	if ( \wp_attachment_is( 'video', $attachment_id ) ) {
		return 'Video';
	}
	return null;
}

/**
 * CSS セレクターから添付ファイル ID を求める
 *
 * @param string $css_selector CSS セレクター (例: `img.wp-image-123`、`video.wp-video-456`)
 * @return ?int 添付ファイル ID。添付ファイルを表すセレクターでなければ null
 */
function attachment_id_from_css_selector( string $css_selector ): ?int {
	foreach ( ATTACHMENT_CLASS_PREFIXES as $tag => $prefix ) {
		if ( \preg_match( '/\A' . \preg_quote( "{$tag}.{$prefix}", '/' ) . '([1-9][0-9]*)\z/', $css_selector, $matches ) ) {
			return (int) $matches[1];
		}
	}
	return null;
}

/**
 * CA から、添付ファイルを対象とする External Resource Target を取り出す
 *
 * 同じ添付ファイルの target が複数ある場合は最初のものを使う。
 *
 * @param ?array $payload CA (JWT のペイロード)
 * @return array<int, array{integrity: string, css_selector: string}> 添付ファイル ID ごとの target
 */
function attachment_targets( ?array $payload ): array {
	$targets = \is_array( $payload['target'] ?? null ) ? $payload['target'] : array();
	$result  = array();

	foreach ( $targets as $target ) {
		if (
			! \is_array( $target ) ||
			'ExternalResourceTargetIntegrity' !== ( $target['type'] ?? null ) ||
			! \is_string( $target['integrity'] ?? null ) ||
			! \is_string( $target['cssSelector'] ?? null )
		) {
			continue;
		}
		$id = attachment_id_from_css_selector( $target['cssSelector'] );
		if ( null === $id || isset( $result[ $id ] ) ) {
			continue;
		}
		$result[ $id ] = array(
			'integrity'    => $target['integrity'],
			'css_selector' => $target['cssSelector'],
		);
	}

	return $result;
}

/**
 * CA の有効期限
 *
 * @param ?array $payload CA (JWT のペイロード)
 * @return ?int 有効期限 (UNIX 時刻)。無い場合は null
 */
function payload_expiry( ?array $payload ): ?int {
	if ( isset( $payload['exp'] ) && \is_numeric( $payload['exp'] ) ) {
		return (int) $payload['exp'];
	}
	if ( isset( $payload['validUntil'] ) && \is_string( $payload['validUntil'] ) ) {
		$time = \strtotime( $payload['validUntil'] );
		return false === $time ? null : $time;
	}
	return null;
}

/**
 * サイト全体に一致する allowedUrl の URL Pattern
 *
 * 単体の CA は、その画像・動画を掲載した記事のページで検証するため、サイトのすべてのページを許可する。
 *
 * @link https://docs.originator-profile.org/ja/opb/ca-model/ca/
 *
 * @param string $home_url サイトのホーム URL
 * @return ?string URL Pattern (例: `https://example.com/*`)。URL を解釈できなければ null
 */
function site_url_pattern( string $home_url ): ?string {
	// phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- Pure PHP utility; WordPress is not available in unit tests.
	$parts = \parse_url( $home_url );
	if ( ! \is_array( $parts ) || empty( $parts['scheme'] ) || empty( $parts['host'] ) ) {
		return null;
	}

	$origin = \strtolower( $parts['scheme'] ) . '://' . \strtolower( $parts['host'] ) . ( isset( $parts['port'] ) ? ':' . $parts['port'] : '' );
	$path   = $parts['path'] ?? '/';
	if ( ! \str_ends_with( $path, '/' ) ) {
		$path .= '/';
	}

	// パスに URL Pattern の構文として解釈される文字があれば、エスケープする.
	return $origin . \preg_replace( '/[\\\\:*?()+{}]/', '\\\\$0', $path ) . '*';
}

/**
 * 添付ファイルの Integrity メタデータから、単体の CA の target を作る
 *
 * 記事の CA の target と同じ形 (画像はすべてのサイズのハッシュ値、`img.wp-image-{ID}` または `video.wp-video-{ID}`) にする。
 *
 * @param int $attachment_id 添付ファイル ID
 * @return ?array{integrity: string, css_selector: string} target。作れなければ null
 */
function attachment_target( int $attachment_id ): ?array {
	$type      = media_type( $attachment_id );
	$integrity = valid_integrity_values( \get_post_meta( $attachment_id, '_profile_attachment_integrity', true ) );
	if ( null === $type || empty( $integrity ) ) {
		return null;
	}

	$tag = 'Image' === $type ? 'img' : 'video';
	return array(
		'integrity'    => \implode( ' ', $integrity ),
		'css_selector' => "{$tag}." . ATTACHMENT_CLASS_PREFIXES[ $tag ] . $attachment_id,
	);
}

/**
 * HTML を取り除いたプレーンテキスト
 *
 * 実体参照はタグを除いた後に復号する。先に復号すると、`&lt;video&gt;` のように文字として書かれた「<video>」までタグとして除いてしまう。
 * 結果は `<` や `>` を文字として含み得るため、HTML に出力する側でエスケープする。
 *
 * @param mixed $value 値
 * @return string プレーンテキスト
 */
function plain_text( mixed $value ): string {
	if ( ! \is_string( $value ) ) {
		return '';
	}
	return \trim( \html_entity_decode( \wp_strip_all_tags( $value ), ENT_QUOTES | ENT_HTML5, 'UTF-8' ) );
}

/**
 * 添付ファイルのタイトル。空ならファイル名
 *
 * @param \WP_Post $attachment 添付ファイル
 * @return string タイトル
 */
function attachment_name( \WP_Post $attachment ): string {
	$name = plain_text( $attachment->post_title );
	if ( '' !== $name ) {
		return $name;
	}
	$file = \get_attached_file( $attachment->ID );
	return \is_string( $file ) ? \wp_basename( $file ) : '';
}

/**
 * 添付ファイルの説明。説明、キャプション、代替テキストの順に、最初に空でないものを使う
 *
 * @param \WP_Post $attachment 添付ファイル
 * @return string 説明 (いずれも空なら空文字列)
 */
function attachment_description( \WP_Post $attachment ): string {
	$candidates = array(
		$attachment->post_content,
		$attachment->post_excerpt,
		\get_post_meta( $attachment->ID, '_wp_attachment_image_alt', true ),
	);
	foreach ( $candidates as $candidate ) {
		$text = plain_text( $candidate );
		if ( '' !== $text ) {
			return $text;
		}
	}
	return '';
}

/**
 * 添付ファイルの未署名 CA を作る
 *
 * @param \WP_Post                                       $attachment 添付ファイル
 * @param array{integrity: string, css_selector: string} $target target
 * @param string                                         $issuer_id CA 発行者 ID
 * @param ?string                                        $subject CA ID (更新時)
 * @return ?MediaUca 未署名 CA。作れなければ null
 */
function create_media_uca( \WP_Post $attachment, array $target, string $issuer_id, ?string $subject = null ): ?MediaUca {
	$type        = media_type( $attachment->ID );
	$allowed_url = site_url_pattern( \home_url( '/' ) );
	if ( null === $type || null === $allowed_url ) {
		return null;
	}

	$metadata = \wp_get_attachment_metadata( $attachment->ID );
	$credit   = \is_array( $metadata ) ? plain_text( $metadata['image_meta']['credit'] ?? '' ) : '';
	$image    = 'Video' === $type && \has_post_thumbnail( $attachment ) ? \get_the_post_thumbnail_url( $attachment, 'full' ) : false;
	$created  = \get_the_date( \DateTimeInterface::RFC3339, $attachment );
	$modified = \get_the_modified_date( \DateTimeInterface::RFC3339, $attachment );

	return new MediaUca(
		issuer: $issuer_id,
		type: $type,
		allowed_url: $allowed_url,
		locale: \str_replace( '_', '-', \get_locale() ),
		integrity: $target['integrity'],
		css_selector: $target['css_selector'],
		name: attachment_name( $attachment ),
		description: attachment_description( $attachment ),
		subject: $subject,
		image: \is_string( $image ) && '' !== $image ? $image : null,
		date_created: \is_string( $created ) && '' !== $created ? $created : null,
		date_modified: \is_string( $modified ) && '' !== $modified ? $modified : null,
		creator: '' === $credit ? array() : array( $credit ),
		encoding_format: '' === $attachment->post_mime_type ? null : $attachment->post_mime_type,
	);
}

/**
 * 発行内容のハッシュ値。CA ID は含めない
 *
 * @param MediaUca $uca 未署名 CA
 * @return string ハッシュ値
 */
function media_uca_digest( MediaUca $uca ): string {
	$without_subject          = clone $uca;
	$without_subject->subject = null;
	return \hash( 'sha256', (string) $without_subject->to_json() );
}

/**
 * 添付ファイル単位の排他ロックの中で処理する
 *
 * 同じ画像を掲載した記事を同時に公開した場合などに、同じ添付ファイルの CA を重複して登録しないようにする。
 *
 * @param int      $attachment_id 添付ファイル ID
 * @param callable $callback 処理
 * @return mixed 処理の結果。ロックを取得できなければ null
 */
function with_media_lock( int $attachment_id, callable $callback ): mixed {
	global $wpdb;
	$lock = \hash( 'sha256', DB_NAME . ':' . $wpdb->prefix . ':media-ca:' . $attachment_id );
	// phpcs:ignore WordPress.DB.DirectDatabaseQuery -- DB接続単位の排他ロック。結果はキャッシュしない。
	$acquired = $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 0)', $lock ) );
	if ( 1 !== (int) $acquired ) {
		return null;
	}
	try {
		return $callback();
	} finally {
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery -- 必ず取得した接続のロックを解放する。
		$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
	}
}

/**
 * 添付ファイルの単体の CA を発行・更新する
 *
 * 発行内容が前回と同じで、有効期限も十分に残っている場合は再発行しない。
 *
 * @param int    $attachment_id 添付ファイル ID
 * @param ?array $target 記事の CA に含めた target。省略時は Integrity メタデータから作る
 * @param ?int   $min_expiry この時刻より前に有効期限が切れる CA は、内容が同じでも再発行する
 * @return 'issued'|'unchanged'|'skipped'|'failed' 結果
 */
function issue_media_ca( int $attachment_id, ?array $target = null, ?int $min_expiry = null ): string {
	$attachment = \get_post( $attachment_id );
	if ( ! $attachment instanceof \WP_Post || 'attachment' !== $attachment->post_type || null === media_type( $attachment_id ) ) {
		return 'skipped';
	}
	if ( is_excluded_media( $attachment_id ) ) {
		// 発行中に除外した場合など、除外した後に保存された CA が残っていれば削除する.
		if ( is_nonempty_ca_array( \get_post_meta( $attachment_id, CAS_META, true ) ) ) {
			delete_media_ca( $attachment_id );
		}
		return 'skipped';
	}

	$target ??= attachment_target( $attachment_id );
	if ( null === $target ) {
		debug( "Attachment ID {$attachment_id}: no valid integrity metadata, skipping media CA issuance" );
		return 'skipped';
	}

	$admin_secret = \get_option( 'profile_ca_server_admin_secret' );
	$issuer_id    = \get_option( 'profile_ca_issuer_id' );
	if ( ! \is_string( $admin_secret ) || '' === $admin_secret || ! \is_string( $issuer_id ) || '' === $issuer_id ) {
		debug( 'Missing required CA server configuration (admin_secret or issuer_id) for media CA' );
		return 'failed';
	}

	$result = with_media_lock(
		$attachment_id,
		function () use ( $attachment, $target, $issuer_id, $admin_secret, $min_expiry ): string {
			$saved_cas = \get_post_meta( $attachment->ID, CAS_META, true );
			$saved_cas = is_nonempty_ca_array( $saved_cas ) ? \array_values( $saved_cas ) : null;
			$subject   = null === $saved_cas ? false : extract_uuid_from_jwt( $saved_cas[0] );

			$uca = create_media_uca( $attachment, $target, $issuer_id, false === $subject ? null : $subject );
			if ( null === $uca ) {
				debug( "Attachment ID {$attachment->ID}: could not create the media UCA" );
				return 'failed';
			}

			$digest = media_uca_digest( $uca );
			if ( null !== $saved_cas && \get_post_meta( $attachment->ID, DIGEST_META, true ) === $digest ) {
				$expiry = payload_expiry( jwt_payload( $saved_cas[0], 'issue_media_ca' ) );
				if ( null === $min_expiry || null === $expiry || $expiry >= $min_expiry ) {
					return 'unchanged';
				}
			}

			$cas = issue_ca( $uca, $admin_secret );
			if ( ! is_nonempty_ca_array( $cas ) ) {
				debug( "Attachment ID {$attachment->ID}: failed to issue a non-empty media CA" );
				return 'failed';
			}

			\update_post_meta( $attachment->ID, CAS_META, \array_values( $cas ) );
			\update_post_meta( $attachment->ID, DIGEST_META, $digest );
			return 'issued';
		}
	);

	if ( null === $result ) {
		debug( "Attachment ID {$attachment_id}: another process is issuing the media CA, skipping" );
		return 'skipped';
	}
	return $result;
}

/**
 * 記事の CA に含めた画像・動画の単体の CA を発行・更新する
 *
 * 前回までに CA サーバーから削除できなかった単体の CA の削除も、あらためて試みる。
 *
 * @param array $uca_list 記事の未署名 CA (list<\Profile\Uca\Uca>、ページごと)
 * @param array $post_cas 発行した記事の CAS (ページごと)
 * @return int 発行に失敗した数
 */
function issue_post_media_cas( array $uca_list, array $post_cas ): int {
	// 設定を無効にした後も、削除できていない CA を残さない.
	retry_pending_deletions();

	if ( ! is_enabled() ) {
		return 0;
	}

	$targets = array();
	foreach ( $uca_list as $uca ) {
		foreach ( $uca->external_resources as $resource ) {
			$id = isset( $resource['css_selector'] ) ? attachment_id_from_css_selector( $resource['css_selector'] ) : null;
			if ( null === $id || isset( $targets[ $id ] ) ) {
				continue;
			}
			$targets[ $id ] = array(
				'integrity'    => $resource['integrity'],
				'css_selector' => $resource['css_selector'],
			);
		}
	}

	// 単体の CA が記事の CA より先に失効しないよう、記事の CA の有効期限を基準に再発行するかを決める.
	$min_expiry = null;
	foreach ( $post_cas as $cas ) {
		$expiry = \is_array( $cas ) && \is_string( $cas[0] ?? null ) ? payload_expiry( jwt_payload( $cas[0], 'issue_post_media_cas' ) ) : null;
		if ( null !== $expiry ) {
			$min_expiry = null === $min_expiry ? $expiry : \min( $min_expiry, $expiry );
		}
	}
	if ( null !== $min_expiry ) {
		$min_expiry -= REISSUE_MARGIN;
	}

	$failed = 0;
	foreach ( $targets as $id => $target ) {
		if ( 'failed' === issue_media_ca( $id, $target, $min_expiry ) ) {
			++$failed;
		}
	}
	return $failed;
}

/**
 * 記事のページの CAS に加える、画像・動画の単体の CA
 *
 * 記事の CA の target と同じ target (integrity と cssSelector) を持つ単体の CA だけを加える。
 * 異なる target の CA を加えると、記事の CA の検証が通るページでも単体の CA の検証が失敗し、
 * ページ全体の検証が失敗するため。
 *
 * @param array $page_cas 記事のページの CAS (list<string>)
 * @param ?int  $now 現在時刻 (UNIX 時刻)
 * @return list<string> 加える CA
 */
function page_media_cas( array $page_cas, ?int $now = null ): array {
	if ( ! is_enabled() ) {
		return array();
	}

	$now   ??= \time();
	$targets = array();
	foreach ( $page_cas as $credential ) {
		$targets += attachment_targets( jwt_payload( (string) $credential, 'page_media_cas' ) );
	}

	$media_cas = array();
	foreach ( $targets as $id => $target ) {
		foreach ( deliverable_media_cas( $id, $target, $now ) as $credential ) {
			if ( ! \in_array( $credential, $page_cas, true ) && ! \in_array( $credential, $media_cas, true ) ) {
				$media_cas[] = $credential;
			}
		}
	}
	return $media_cas;
}

/**
 * 配信してよい添付ファイルの単体の CAS
 *
 * @param int                                            $attachment_id 添付ファイル ID
 * @param array{integrity: string, css_selector: string} $target 記事の CA の target
 * @param int                                            $now 現在時刻 (UNIX 時刻)
 * @return list<string> CAS。配信しない場合は空配列
 */
function deliverable_media_cas( int $attachment_id, array $target, int $now ): array {
	if ( null === media_type( $attachment_id ) || is_excluded_media( $attachment_id ) ) {
		return array();
	}

	$cas = \get_post_meta( $attachment_id, CAS_META, true );
	if ( ! is_nonempty_ca_array( $cas ) ) {
		return array();
	}
	$cas     = \array_values( $cas );
	$payload = jwt_payload( $cas[0], 'deliverable_media_cas' );
	$expiry  = payload_expiry( $payload );
	if ( null !== $expiry && $expiry <= $now ) {
		debug( "Attachment ID {$attachment_id}: the media CA has expired, not delivering it" );
		return array();
	}
	if ( ( attachment_targets( $payload )[ $attachment_id ] ?? null ) !== $target ) {
		debug( "Attachment ID {$attachment_id}: the media CA target differs from the article CA, not delivering it" );
		return array();
	}
	return $cas;
}

/**
 * 添付ファイルの単体の CA を CA サーバーから削除する
 *
 * 削除できなかった CA は記録しておき、次に記事の CA を発行したときに retry_pending_deletions() で再試行する。
 *
 * @param int $attachment_id 添付ファイル ID
 * @return bool 削除できた (または CA が無かった) 場合は true
 */
function delete_media_ca( int $attachment_id ): bool {
	$cas  = \get_post_meta( $attachment_id, CAS_META, true );
	$uuid = is_nonempty_ca_array( $cas ) ? extract_uuid_from_jwt( \array_values( $cas )[0] ) : false;
	if ( false !== $uuid ) {
		// リクエストの途中で PHP が強制終了しても CA ID を失わないよう、送信前に記録する.
		\add_option( pending_deletion_option( $uuid ), $uuid, '', false );
	}
	\delete_post_meta( $attachment_id, CAS_META );
	\delete_post_meta( $attachment_id, DIGEST_META );

	return false === $uuid || ! \is_wp_error( request_media_ca_deletion( $uuid ) );
}

/**
 * CA サーバーからの削除が終わっていない CA を記録するオプションの名前
 *
 * @param string $uuid CA ID
 * @return string オプションの名前
 */
function pending_deletion_option( string $uuid ): string {
	return PENDING_DELETION_OPTION_PREFIX . \hash( 'sha256', $uuid );
}

/**
 * CA サーバーからの削除が終わっていない CA ID の一覧
 *
 * @return list<string> CA ID の一覧 (記録した順)
 */
function pending_deletions(): array {
	global $wpdb;
	// phpcs:ignore WordPress.DB.DirectDatabaseQuery -- 名前の接頭辞でオプションを検索する API が無い。別の処理の記録も読むため、キャッシュしない。
	return $wpdb->get_col( $wpdb->prepare( "SELECT option_value FROM {$wpdb->options} WHERE option_name LIKE %s ORDER BY option_id", $wpdb->esc_like( PENDING_DELETION_OPTION_PREFIX ) . '%' ) );
}

/**
 * 単体の CA の削除を CA サーバーに要求し、削除できたら記録を消す
 *
 * CA サーバーに存在しない (404) CA は削除済みとして扱う。
 *
 * @param string $uuid CA ID
 * @return bool|\WP_Error 削除できた場合は true、できなかった場合は \WP_Error
 */
function request_media_ca_deletion( string $uuid ): bool|\WP_Error {
	$admin_secret = \get_option( 'profile_ca_server_admin_secret' );
	$result       = \is_string( $admin_secret ) && '' !== $admin_secret
		? request_ca( build_ca_endpoint( "/ca/{$uuid}" ), $admin_secret, 'DELETE' )
		: new \WP_Error( 'ca_missing_admin_secret', 'Missing CA server admin secret for media CA deletion.' );
	if ( \is_wp_error( $result ) && ! is_ca_not_found( $result ) ) {
		debug( "Failed to delete the media CA {$uuid}; it will be retried after the next article CA issuance: " . $result->get_error_message() );
		return $result;
	}

	\delete_option( pending_deletion_option( $uuid ) );
	debug( "Deleted the media CA {$uuid}" );
	return true;
}

/** CA サーバーから削除できなかった単体の CA の削除を再試行する */
function retry_pending_deletions(): void {
	foreach ( pending_deletions() as $uuid ) {
		$result = request_media_ca_deletion( $uuid );
		// HTTP の応答が無ければ、残りもタイムアウトまで待つことになるため、次の機会に回す.
		if ( \is_wp_error( $result ) && ! isset( ( (array) $result->get_error_data() )['status'] ) ) {
			return;
		}
	}
}

/**
 * 添付ファイルのタイトルや説明を変更したとき、発行済みの単体の CA を更新する
 *
 * 掲載している記事の CA の有効期限は、ここでは確認しない。更新した CA の有効期限は発行時点から数え直され、
 * 内容が同じで更新しなかった場合も、次に記事の CA を発行するときに確認するため。
 *
 * @param int $attachment_id 添付ファイル ID
 */
function attachment_updated( int $attachment_id ) {
	if ( ! is_enabled() || ! is_nonempty_ca_array( \get_post_meta( $attachment_id, CAS_META, true ) ) ) {
		return;
	}
	$result = issue_media_ca( $attachment_id );
	debug( "Attachment ID {$attachment_id}: media CA update result: {$result}" );
}

/**
 * 添付ファイルを削除するとき、単体の CA を CA サーバーから削除する
 *
 * @param int $attachment_id 添付ファイル ID
 */
function delete_attachment( int $attachment_id ) {
	delete_media_ca( $attachment_id );
}

/**
 * 添付ファイルの編集画面に、単体の CA の除外フィールドを加える
 *
 * @param array    $fields フィールド
 * @param \WP_Post $post 添付ファイル
 * @return array フィールド
 */
function attachment_fields_to_edit( array $fields, \WP_Post $post ): array {
	if ( null === media_type( $post->ID ) ) {
		return $fields;
	}

	$name = "attachments[{$post->ID}][" . EXCLUDED_FIELD . ']';
	if ( ! is_enabled() ) {
		$status = '単体の CA の発行は設定で無効です。';
	} elseif ( is_excluded_media( $post->ID ) ) {
		$status = 'このメディアには単体の CA を発行しません。';
	} elseif ( is_nonempty_ca_array( \get_post_meta( $post->ID, CAS_META, true ) ) ) {
		$status = '単体の CA を発行済みです。';
	} else {
		$status = '掲載した記事の公開・更新時に、単体の CA を発行します。';
	}

	$fields[ EXCLUDED_FIELD ] = array(
		'label' => '単体の CA',
		'input' => 'html',
		// チェックを外した場合も値を送るよう、同じ名前の hidden 要素を先に置く.
		'html'  => '<input type="hidden" name="' . \esc_attr( $name ) . '" value="0" />'
			. '<label><input type="checkbox" name="' . \esc_attr( $name ) . '" value="1"' . \checked( is_excluded_media( $post->ID ), true, false ) . ' /> 発行しない</label>',
		'helps' => $status . ' 他者が権利を持つ素材など、自社名義で署名しないメディアは「発行しない」にしてください。',
	);
	return $fields;
}

/**
 * 添付ファイルの単体の CA の除外を保存する
 *
 * 除外した場合は、発行済みの単体の CA を CA サーバーから削除する。削除できなくても、除外した時点で配信を止める。
 *
 * @param array $post 添付ファイルの投稿データ
 * @param array $attachment 送信されたフィールド
 * @return array 添付ファイルの投稿データ
 */
function attachment_fields_to_save( array $post, array $attachment ): array {
	if ( ! \array_key_exists( EXCLUDED_FIELD, $attachment ) ) {
		return $post;
	}

	$attachment_id = (int) ( $post['ID'] ?? 0 );
	if ( $attachment_id <= 0 || ! \current_user_can( 'edit_post', $attachment_id ) ) {
		return $post;
	}

	if ( '1' === (string) $attachment[ EXCLUDED_FIELD ] ) {
		\update_post_meta( $attachment_id, EXCLUDED_META, '1' );
		delete_media_ca( $attachment_id );
	} else {
		\delete_post_meta( $attachment_id, EXCLUDED_META );
	}
	return $post;
}
