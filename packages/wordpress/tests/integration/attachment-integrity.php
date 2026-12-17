<?php
/**
 * Real WordPress checks for attachment integrity metadata.
 *
 * @package Profile
 */

if ( ! defined( 'WP_CLI' ) || ! WP_CLI ) {
	throw new RuntimeException( 'This script must be run through wp eval-file.' );
}

// These checks create and remove image files directly.
// phpcs:disable WordPress.WP.AlternativeFunctions

function profile_integrity_assert( bool $condition, string $message ): void {
	if ( ! $condition ) {
		throw new RuntimeException( esc_html( $message ) );
	}
}

/**
 * Create a PNG file large enough to have sub sizes.
 *
 * @param string $file File path.
 */
function profile_integrity_create_png( string $file ): void {
	$image = imagecreatetruecolor( 400, 300 );
	imagefill( $image, 0, 0, imagecolorallocate( $image, 30, 120, 200 ) );
	imagepng( $image, $file );
	imagedestroy( $image );
}

require_once ABSPATH . 'wp-admin/includes/image.php';

$previous_user   = get_current_user_id();
$basedir         = WP_CONTENT_DIR . '/profile-integrity-uploads-' . wp_generate_password( 8, false );
$baseurl         = content_url( basename( $basedir ) );
$attachment_id   = 0;
$document_id     = 0;
$parent_id       = 0;
$fixture_post_id = 0;
$video_id        = 0;
$unused_video_id = 0;
$video_post_id   = 0;
$shared_post_id  = 0;
$request_body    = null;
$max_bytes       = 0;
$filters         = array();
$options         = array(
	'profile_ca_server_hostname'     => 'example.test',
	'profile_ca_issuer_id'           => 'dns:example.test',
	'profile_ca_server_admin_secret' => 'test:secret',
	'profile_ca_excluded_urls'       => array(),
);
foreach ( $options as $name => $value ) {
	$filters[ 'pre_option_' . $name ] = static fn () => $value;
}
// UPLOADS 定数や upload_path オプションでアップロード先を変えたサイトを再現する (WP_CONTENT_DIR/uploads 以外).
$filters['upload_dir']       = static function ( array $uploads ) use ( $basedir, $baseurl ) {
	$uploads['basedir'] = $basedir;
	$uploads['baseurl'] = $baseurl;
	$uploads['path']    = $basedir . $uploads['subdir'];
	$uploads['url']     = $baseurl . $uploads['subdir'];
	return $uploads;
};
$filters['pre_http_request'] = static function ( $preempt, array $args ) use ( &$request_body ) {
	$request_body = $args['body'] ?? null;
	return array(
		'headers'  => array(),
		'body'     => '["test-ca"]',
		'response' => array( 'code' => 200 ),
		'cookies'  => array(),
	);
};
// 動画のサイズの上限. 初期値は無制限 (0) で、テスト中に変更する.
$filters['profile_video_integrity_max_bytes'] = static function () use ( &$max_bytes ) {
	return $max_bytes;
};
foreach ( $filters as $hook => $callback ) {
	add_filter( $hook, $callback, 10, 2 );
}
$sign_priority = has_action( 'transition_post_status', '\Profile\Issue\sign_post' );
remove_action( 'transition_post_status', '\Profile\Issue\sign_post', $sign_priority );

try {
	$admins = get_users(
		array(
			'role'   => 'administrator',
			'number' => 1,
		)
	);
	profile_integrity_assert( ! empty( $admins ), 'An administrator is required.' );
	wp_set_current_user( $admins[0]->ID );

	$uploads = wp_upload_dir();
	profile_integrity_assert( $basedir === $uploads['basedir'], 'The custom upload directory was not applied.' );
	wp_mkdir_p( $uploads['path'] );
	$file = $uploads['path'] . '/profile-integrity.png';
	profile_integrity_create_png( $file );

	// 他の投稿に添付された画像を再利用するケース.
	$parent_id = wp_insert_post(
		array(
			'post_title'  => 'Integrity parent fixture',
			'post_status' => 'draft',
		),
		true
	);
	profile_integrity_assert( ! is_wp_error( $parent_id ), 'Could not create the parent post.' );
	$attachment_id = wp_insert_attachment(
		array(
			'post_mime_type' => 'image/png',
			'post_title'     => 'Integrity fixture',
			'post_status'    => 'inherit',
		),
		$file,
		$parent_id,
		true
	);
	profile_integrity_assert( ! is_wp_error( $attachment_id ), 'Could not create the attachment.' );

	// wp_generate_attachment_metadata フィルター経由で integrity が保存される.
	$metadata = wp_generate_attachment_metadata( $attachment_id, $file );
	wp_update_attachment_metadata( $attachment_id, $metadata );
	profile_integrity_assert( ! empty( $metadata['sizes'] ), 'The fixture image has no sub sizes.' );
	$integrity = get_post_meta( $attachment_id, '_profile_attachment_integrity', true );
	profile_integrity_assert( is_array( $integrity ), 'Integrity metadata was not saved.' );
	profile_integrity_assert( \Profile\Issue\create_integrity( $file ) === ( $integrity['full'] ?? null ), 'The full size integrity does not match the original file.' );
	profile_integrity_assert( count( $metadata['sizes'] ) + 1 === count( $integrity ), 'Some sub size integrity values are missing.' );
	profile_integrity_assert( \Profile\Issue\valid_integrity_values( $integrity ) === array_values( $integrity ), 'Invalid integrity values were saved.' );

	// 以前のバージョンで保存された不正な値は出力しない.
	$valid = $integrity['full'];
	update_post_meta(
		$attachment_id,
		'_profile_attachment_integrity',
		array(
			'full'      => 'sha256-',
			'thumbnail' => $valid,
		)
	);
	$block = array(
		'blockName' => 'core/image',
		'attrs'     => array( 'id' => $attachment_id ),
	);
	$html  = \Profile\Post\block_image( '<figure class="wp-block-image"><img src="x.png" /></figure>', $block );
	profile_integrity_assert( str_contains( $html, 'integrity="' . esc_attr( $valid ) . '"' ), 'The valid integrity value was not rendered.' );
	profile_integrity_assert( ! str_contains( $html, 'sha256- ' ) && ! str_contains( $html, 'sha256-"' ), 'An empty integrity value was rendered.' );

	// CA 発行時に、本文の画像ブロックが参照する他の投稿の添付画像の integrity も再計算する.
	$fixture_post_id = wp_insert_post(
		array(
			'post_title'   => 'Integrity post fixture',
			'post_status'  => 'publish',
			'post_content' => '<!-- wp:image {"id":' . $attachment_id . ',"sizeSlug":"full"} --><figure class="wp-block-image size-full"><img src="' . esc_url( wp_get_attachment_url( $attachment_id ) ) . '" alt="" class="wp-image-' . $attachment_id . '"/></figure><!-- /wp:image -->',
		),
		true
	);
	profile_integrity_assert( ! is_wp_error( $fixture_post_id ), 'Could not create the post.' );
	profile_integrity_assert( in_array( $attachment_id, \Profile\Issue\collect_media_attachment_ids( get_post( $fixture_post_id ) ), true ), 'The reused image was not collected.' );
	$result = \Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_integrity_assert( 'success' === $result['status'], 'CA issuance failed: ' . ( $result['message'] ?? '' ) );
	profile_integrity_assert( get_post_meta( $attachment_id, '_profile_attachment_integrity', true ) === $integrity, 'Integrity metadata was not recomputed during CA issuance.' );
	$request   = is_string( $request_body ) ? json_decode( $request_body, true ) : null;
	$resources = array_values(
		array_filter(
			$request['target'] ?? array(),
			static fn ( $target ) => 'ExternalResourceTargetIntegrity' === ( $target['type'] ?? null )
		)
	);
	profile_integrity_assert( 1 === count( $resources ), 'The CA request does not contain the image as an external resource.' );
	profile_integrity_assert( implode( ' ', $integrity ) === $resources[0]['integrity'], 'The CA request does not contain the recomputed image integrity.' );

	// 一部のサイズのファイルを読み込めない場合は、そのサイズだけを保存しない.
	$thumbnail = dirname( $file ) . '/' . $metadata['sizes']['thumbnail']['file'];
	unlink( $thumbnail );
	\Profile\Issue\update_attachment_integrity_metadata( wp_get_attachment_metadata( $attachment_id ), $attachment_id );
	$partial = $integrity;
	unset( $partial['thumbnail'] );
	profile_integrity_assert( get_post_meta( $attachment_id, '_profile_attachment_integrity', true ) === $partial, 'Integrity metadata for a missing size was saved.' );

	// ファイルを読み込めない場合は不正な値を保存せず、メタデータを削除する.
	foreach ( glob( $uploads['path'] . '/profile-integrity*.png' ) as $image ) {
		unlink( $image );
	}
	\Profile\Issue\update_attachment_integrity_metadata( wp_get_attachment_metadata( $attachment_id ), $attachment_id );
	profile_integrity_assert( '' === get_post_meta( $attachment_id, '_profile_attachment_integrity', true ), 'Integrity metadata was kept for missing files.' );

	// 画像と動画以外の添付ファイルは対象外とする.
	$document_file = $uploads['path'] . '/profile-integrity.txt';
	file_put_contents( $document_file, 'not an image' );
	$document_id = wp_insert_attachment(
		array(
			'post_mime_type' => 'text/plain',
			'post_title'     => 'Integrity document fixture',
			'post_status'    => 'inherit',
		),
		$document_file,
		0,
		true
	);
	profile_integrity_assert( ! is_wp_error( $document_id ), 'Could not create the document attachment.' );
	\Profile\Issue\update_attachment_integrity_metadata( array(), $document_id );
	profile_integrity_assert( '' === get_post_meta( $document_id, '_profile_attachment_integrity', true ), 'Integrity metadata was saved for a non-image attachment.' );

	// 動画はサイズ違いを持たないため、オリジナルのファイルだけを計算する.
	$video_file = $uploads['path'] . '/profile-integrity.mp4';
	file_put_contents( $video_file, str_repeat( 'profile video fixture ', 1024 ) );
	$video_id = wp_insert_attachment(
		array(
			'post_mime_type' => 'video/mp4',
			'post_title'     => 'Integrity video fixture',
			'post_status'    => 'inherit',
		),
		$video_file,
		$parent_id,
		true
	);
	profile_integrity_assert( ! is_wp_error( $video_id ), 'Could not create the video attachment.' );
	wp_update_attachment_metadata( $video_id, wp_generate_attachment_metadata( $video_id, $video_file ) );
	$video_integrity = array( 'full' => \Profile\Issue\create_integrity( $video_file ) );
	profile_integrity_assert( null !== $video_integrity['full'], 'The video fixture integrity could not be computed.' );
	profile_integrity_assert( get_post_meta( $video_id, '_profile_attachment_integrity', true ) === $video_integrity, 'Only the original video file integrity should be saved.' );

	// 動画ブロックの video 要素に integrity 属性と wp-video-{添付ID} クラスを付与する.
	$video_block = array(
		'blockName' => 'core/video',
		'attrs'     => array( 'id' => $video_id ),
	);
	$video_html  = \Profile\Post\block_video( '<figure class="wp-block-video"><video class="is-test" controls src="x.mp4"></video></figure>', $video_block );
	$processor   = new WP_HTML_Tag_Processor( $video_html );
	profile_integrity_assert( $processor->next_tag( 'video' ), 'The video element was removed.' );
	profile_integrity_assert( $video_integrity['full'] === $processor->get_attribute( 'integrity' ), 'The video integrity was not rendered.' );
	profile_integrity_assert( true === $processor->has_class( 'is-test' ) && true === $processor->has_class( "wp-video-{$video_id}" ), 'The video attachment class was not added.' );
	$no_id_html     = '<figure class="wp-block-video"><video controls src="https://example.test/external.mp4"></video></figure>';
	$no_id_rendered = \Profile\Post\block_video(
		$no_id_html,
		array(
			'blockName' => 'core/video',
			'attrs'     => array(),
		)
	);
	profile_integrity_assert( $no_id_html === $no_id_rendered, 'A video block without an attachment ID was changed.' );

	// CA 発行時に、本文の動画ブロックが参照する他の投稿の添付動画の integrity を再計算し、CA の target に含める.
	$video_post_id = wp_insert_post(
		array(
			'post_title'   => 'Integrity video post fixture',
			'post_status'  => 'publish',
			'post_content' => '<!-- wp:video {"id":' . $video_id . '} --><figure class="wp-block-video"><video controls src="' . esc_url( wp_get_attachment_url( $video_id ) ) . '"></video></figure><!-- /wp:video -->',
		),
		true
	);
	profile_integrity_assert( ! is_wp_error( $video_post_id ), 'Could not create the video post.' );

	// 本文で使っていない添付動画は、ハッシュ計算の対象にしない.
	$unused_video_file = $uploads['path'] . '/profile-integrity-unused.mp4';
	file_put_contents( $unused_video_file, 'unused video fixture' );
	$unused_video_id = wp_insert_attachment(
		array(
			'post_mime_type' => 'video/mp4',
			'post_title'     => 'Unused video fixture',
			'post_status'    => 'inherit',
		),
		$unused_video_file,
		$video_post_id,
		true
	);
	profile_integrity_assert( ! is_wp_error( $unused_video_id ), 'Could not create the unused video attachment.' );
	profile_integrity_assert( array( $video_id ) === \Profile\Issue\collect_media_attachment_ids( get_post( $video_post_id ) ), 'Only the video referenced by the video block should be collected.' );

	update_post_meta( $video_id, '_profile_attachment_integrity', array( 'full' => 'sha256-' ) );
	$request_body = null;
	$result       = \Profile\Issue\issue_post( get_post( $video_post_id ) );
	profile_integrity_assert( 'success' === $result['status'], 'CA issuance for the video post failed: ' . ( $result['message'] ?? '' ) );
	profile_integrity_assert( get_post_meta( $video_id, '_profile_attachment_integrity', true ) === $video_integrity, 'Video integrity metadata was not recomputed during CA issuance.' );
	profile_integrity_assert( '' === get_post_meta( $unused_video_id, '_profile_attachment_integrity', true ), 'Integrity metadata was computed for an unused video.' );
	$request   = is_string( $request_body ) ? json_decode( $request_body, true ) : null;
	$resources = array_values(
		array_filter(
			$request['target'] ?? array(),
			static fn ( $target ) => 'ExternalResourceTargetIntegrity' === ( $target['type'] ?? null )
		)
	);
	profile_integrity_assert(
		array(
			array(
				'type'        => 'ExternalResourceTargetIntegrity',
				'integrity'   => $video_integrity['full'],
				'cssSelector' => "video.wp-video-{$video_id}",
			),
		) === $resources,
		'The CA request does not contain the video as an external resource.'
	);

	// 更新前にアップロードした動画 (Integrity メタデータが無い) を、発行済みの別の記事でも使っているケース.
	delete_post_meta( $video_id, '_profile_attachment_integrity' );
	$shared_post_id = wp_insert_post(
		array(
			'post_title'   => 'Integrity shared video post fixture',
			'post_status'  => 'publish',
			'post_content' => '<!-- wp:paragraph --><p>Shared video fixture</p><!-- /wp:paragraph -->' . get_post( $video_post_id )->post_content,
		),
		true
	);
	profile_integrity_assert( ! is_wp_error( $shared_post_id ), 'Could not create the shared video post.' );
	$shared_cas = array( 'issued-before-update' );
	update_post_meta( $shared_post_id, '_profile_post_cas', array( $shared_cas ) );
	$render      = static fn (): string => trim( apply_filters( 'the_content', get_post( $shared_post_id )->post_content ) );
	$html_before = $render();
	profile_integrity_assert( ! str_contains( $html_before, 'integrity=' ), 'The shared video already has integrity before CA issuance for another post.' );

	// 別の記事の CA 発行で Integrity が計算されると、発行済みの記事の HTML も変わる (HtmlTargetIntegrity では再発行が必要).
	$result = \Profile\Issue\issue_post( get_post( $video_post_id ) );
	profile_integrity_assert( 'success' === $result['status'], 'CA issuance for the video post failed: ' . ( $result['message'] ?? '' ) );
	$html_after = $render();
	$processor  = new WP_HTML_Tag_Processor( $html_after );
	profile_integrity_assert( $processor->next_tag( 'video' ), 'The shared video element was removed.' );
	profile_integrity_assert( $video_integrity['full'] === $processor->get_attribute( 'integrity' ) && true === $processor->has_class( "wp-video-{$video_id}" ), 'The shared video did not get integrity and the attachment class.' );

	// 変わるのは video 要素の integrity 属性とクラスだけで、テキスト (TextTargetIntegrity の対象) は変わらない. 発行済みの CA は配信し続ける.
	$processor = new WP_HTML_Tag_Processor( $html_before );
	$processor->next_tag( 'video' );
	$processor->set_attribute( 'integrity', $video_integrity['full'] );
	$processor->add_class( "wp-video-{$video_id}" );
	profile_integrity_assert( $html_after !== $html_before && $html_after === $processor->get_updated_html(), 'The shared post was changed beyond the video integrity and the attachment class.' );
	profile_integrity_assert( wp_strip_all_tags( $html_before ) === wp_strip_all_tags( $html_after ), 'The text of the shared post was changed.' );
	profile_integrity_assert( \Profile\Delivery\get_cas( $shared_post_id, 1 ) === $shared_cas, 'The issued CA of the shared post is not delivered as is.' );

	// 再発行すると、署名対象の HTML が表示と一致し、動画も CA の target に含まれる.
	$request_body = null;
	$result       = \Profile\Issue\issue_post( get_post( $shared_post_id ) );
	profile_integrity_assert( 'success' === $result['status'], 'CA issuance for the shared video post failed: ' . ( $result['message'] ?? '' ) );
	$request = is_string( $request_body ) ? json_decode( $request_body, true ) : null;
	// phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode -- CA サーバーへ送る data: URL の本文.
	$signed_html = base64_decode( explode( ',', $request['target'][0]['content'] ?? '', 2 )[1] ?? '', true );
	profile_integrity_assert( is_string( $signed_html ) && str_contains( $signed_html, $html_after ), 'The signed HTML does not match the rendered HTML after reissuing.' );
	profile_integrity_assert( "video.wp-video-{$video_id}" === ( $request['target'][1]['cssSelector'] ?? null ), 'The reissued CA request does not contain the shared video.' );

	// サイズが上限ちょうどの動画は計算する.
	$video_bytes = filesize( $video_file );
	$max_bytes   = $video_bytes;
	$result      = \Profile\Issue\issue_post( get_post( $video_post_id ) );
	profile_integrity_assert( 'success' === $result['status'] && ! isset( $result['warning'] ), 'A video at the size limit should be signed without a warning.' );
	profile_integrity_assert( get_post_meta( $video_id, '_profile_attachment_integrity', true ) === $video_integrity, 'Integrity metadata was not computed for a video at the size limit.' );

	// 上限を超えた動画は計算せず、署名の対象から外して CA を発行し、編集画面で警告する.
	$max_bytes    = $video_bytes - 1;
	$request_body = null;
	$result       = \Profile\Issue\issue_post( get_post( $video_post_id ) );
	$request      = is_string( $request_body ) ? json_decode( $request_body, true ) : null;
	profile_integrity_assert( 'success' === $result['status'], 'CA issuance with an oversized video failed: ' . ( $result['message'] ?? '' ) );
	profile_integrity_assert( '' === get_post_meta( $video_id, '_profile_attachment_integrity', true ), 'Integrity metadata was kept for an oversized video.' );
	profile_integrity_assert( array( 'TextTargetIntegrity' ) === array_column( $request['target'] ?? array(), 'type' ), 'An oversized video was included in the CA request.' );
	$notice = \Profile\IssueStatus\get_notice( $video_post_id, true );
	profile_integrity_assert( 'warning' === ( $notice['type'] ?? null ) && str_contains( $notice['message'], 'profile-integrity.mp4' ), 'The oversized video is not shown on the edit screen.' );
	// 一括発行のログにも警告を表示する.
	$row = \Profile\Bulk\row_message( $result );
	profile_integrity_assert( str_starts_with( $row, $result['message'] ) && str_ends_with( $row, $result['warning'] ), 'The bulk issuance log does not contain the oversized video.' );
	// 同じ動画を使うほかの記事からも integrity 属性とクラスが外れる (発行済みの CA は、再発行するまで動画の検証に失敗する).
	profile_integrity_assert( $html_before === $render(), 'The shared post still has the integrity of the oversized video.' );

	// アップロード時も、上限を超えた動画は計算しない. 画像には適用しない.
	$max_bytes = 1;
	wp_generate_attachment_metadata( $unused_video_id, $unused_video_file );
	profile_integrity_assert( '' === get_post_meta( $unused_video_id, '_profile_attachment_integrity', true ), 'Integrity metadata was computed for an oversized video on upload.' );
	profile_integrity_create_png( $file );
	wp_update_attachment_metadata( $attachment_id, wp_generate_attachment_metadata( $attachment_id, $file ) );
	profile_integrity_assert( '' !== get_post_meta( $attachment_id, '_profile_attachment_integrity', true ), 'The video size limit was applied to an image.' );

	// 無制限に戻して再発行すると、動画を署名の対象に戻し、警告を消す. 負の値も無制限として扱う.
	$max_bytes    = -1;
	$request_body = null;
	$result       = \Profile\Issue\issue_post( get_post( $video_post_id ) );
	$request      = is_string( $request_body ) ? json_decode( $request_body, true ) : null;
	profile_integrity_assert( 'success' === $result['status'] && ! isset( $result['warning'] ), 'CA issuance without the size limit failed or returned a warning.' );
	profile_integrity_assert( "video.wp-video-{$video_id}" === ( $request['target'][1]['cssSelector'] ?? null ), 'The video was not signed again after removing the size limit.' );
	profile_integrity_assert( null === \Profile\IssueStatus\get_notice( $video_post_id, true ), 'The oversized video warning was not cleared.' );

	// wp-config.php の定数で上限を設定でき、フィルターはその値を上書きできる.
	remove_filter( 'profile_video_integrity_max_bytes', $filters['profile_video_integrity_max_bytes'] );
	profile_integrity_assert( ! defined( 'PROFILE_VIDEO_INTEGRITY_MAX_BYTES' ), 'PROFILE_VIDEO_INTEGRITY_MAX_BYTES must not be defined in the test environment.' );
	profile_integrity_assert( 0 === \Profile\Issue\video_integrity_max_bytes( $video_id ), 'The default size limit should be unlimited.' );
	define( 'PROFILE_VIDEO_INTEGRITY_MAX_BYTES', 10 );
	profile_integrity_assert( 10 === \Profile\Issue\video_integrity_max_bytes( $video_id ), 'The size limit constant was not applied.' );
	$double = static fn ( int $value, int $id ): int => $id === $video_id ? $value * 2 : $value;
	add_filter( 'profile_video_integrity_max_bytes', $double, 10, 2 );
	profile_integrity_assert( 20 === \Profile\Issue\video_integrity_max_bytes( $video_id ) && 10 === \Profile\Issue\video_integrity_max_bytes( $unused_video_id ), 'The size limit filter was not applied per attachment.' );
	remove_filter( 'profile_video_integrity_max_bytes', $double );

	WP_CLI::success( 'Attachment integrity checks passed.' );
} finally {
	if ( $fixture_post_id && ! is_wp_error( $fixture_post_id ) ) {
		wp_delete_post( $fixture_post_id, true );
	}
	if ( $attachment_id && ! is_wp_error( $attachment_id ) ) {
		wp_delete_attachment( $attachment_id, true );
	}
	if ( $document_id && ! is_wp_error( $document_id ) ) {
		wp_delete_attachment( $document_id, true );
	}
	if ( $unused_video_id && ! is_wp_error( $unused_video_id ) ) {
		wp_delete_attachment( $unused_video_id, true );
	}
	if ( $shared_post_id && ! is_wp_error( $shared_post_id ) ) {
		wp_delete_post( $shared_post_id, true );
	}
	if ( $video_post_id && ! is_wp_error( $video_post_id ) ) {
		wp_delete_post( $video_post_id, true );
	}
	if ( $video_id && ! is_wp_error( $video_id ) ) {
		wp_delete_attachment( $video_id, true );
	}
	if ( $parent_id && ! is_wp_error( $parent_id ) ) {
		wp_delete_post( $parent_id, true );
	}
	foreach ( $filters as $hook => $callback ) {
		remove_filter( $hook, $callback, 10 );
	}
	add_action( 'transition_post_status', '\Profile\Issue\sign_post', $sign_priority, 3 );
	wp_set_current_user( $previous_user );
	if ( is_dir( $basedir ) ) {
		$iterator = new RecursiveIteratorIterator( new RecursiveDirectoryIterator( $basedir, FilesystemIterator::SKIP_DOTS ), RecursiveIteratorIterator::CHILD_FIRST );
		foreach ( $iterator as $entry ) {
			$entry->isDir() ? rmdir( $entry->getPathname() ) : unlink( $entry->getPathname() );
		}
		rmdir( $basedir );
	}
}
