<?php
/**
 * Real WordPress checks for media (Image / Video) CA issuance and delivery.
 *
 * @package Profile
 */

if ( ! defined( 'WP_CLI' ) || ! WP_CLI ) {
	throw new RuntimeException( 'This script must be run through wp eval-file.' );
}

// These checks create media files directly and build dummy JWTs.
// phpcs:disable WordPress.WP.AlternativeFunctions, WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode, WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode

use const Profile\MediaCa\CAS_META;
use const Profile\MediaCa\DIGEST_META;
use const Profile\MediaCa\EXCLUDED_META;
use const Profile\MediaCa\EXCLUDED_FIELD;
use const Profile\IssueStatus\FAILURE_META;

function profile_media_assert( bool $condition, string $message ): void {
	if ( ! $condition ) {
		throw new RuntimeException( esc_html( $message ) );
	}
}

/**
 * Build a dummy JWT whose payload is the given credential.
 *
 * @param array $payload Payload.
 */
function profile_media_jwt( array $payload ): string {
	$encode = static fn ( $value ) => rtrim( strtr( base64_encode( (string) wp_json_encode( $value ) ), '+/', '-_' ), '=' );
	return $encode( array( 'alg' => 'none' ) ) . '.' . $encode( $payload ) . '.signature';
}

require_once ABSPATH . 'wp-admin/includes/image.php';

$previous_user   = get_current_user_id();
$basedir         = WP_CONTENT_DIR . '/profile-media-ca-uploads-' . wp_generate_password( 8, false );
$baseurl         = content_url( basename( $basedir ) );
$image_id        = 0;
$video_id        = 0;
$fixture_post_id = 0;
$enabled         = '0';
$requests        = array();
$fail_media      = false;
$delete_error    = null;
$status_on_media = null;
$next_exp        = time() + YEAR_IN_SECONDS;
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
$filters[ 'pre_option_' . \Profile\MediaCa\ENABLED_OPTION ] = static function () use ( &$enabled ) {
	return $enabled;
};
$filters['upload_dir']                                      = static function ( array $uploads ) use ( $basedir, $baseurl ) {
	$uploads['basedir'] = $basedir;
	$uploads['baseurl'] = $baseurl;
	$uploads['path']    = $basedir . $uploads['subdir'];
	$uploads['url']     = $baseurl . $uploads['subdir'];
	return $uploads;
};
// CA サーバーの代わりに、受け取った未署名 CA に CA ID と有効期限を付けた JWT を返す.
$filters['pre_http_request'] = static function ( $preempt, array $args, string $url ) use ( &$requests, &$fail_media, &$delete_error, &$status_on_media, &$fixture_post_id, &$next_exp ) {
	$body       = isset( $args['body'] ) ? json_decode( $args['body'], true ) : null;
	$requests[] = array(
		'method' => $args['method'],
		'url'    => $url,
		'body'   => $body,
	);
	if ( 'DELETE' === $args['method'] ) {
		if ( 0 === $delete_error ) {
			return new WP_Error( 'http_request_failed', 'Connection timed out' );
		}
		return array(
			'headers'  => array(),
			'body'     => '',
			'response' => array( 'code' => $delete_error ?? 204 ),
			'cookies'  => array(),
		);
	}
	$type = $body['credentialSubject']['type'] ?? null;
	if ( in_array( $type, array( 'Image', 'Video' ), true ) ) {
		$status_on_media = array(
			'failure' => get_post_meta( $fixture_post_id, FAILURE_META, true ),
			'notice'  => \Profile\IssueStatus\get_notice( $fixture_post_id, true ),
		);
	}
	if ( $fail_media && in_array( $type, array( 'Image', 'Video' ), true ) ) {
		return array(
			'headers'  => array(),
			'body'     => '{"error":"failed"}',
			'response' => array( 'code' => 500 ),
			'cookies'  => array(),
		);
	}
	$body['credentialSubject']['id'] ??= 'urn:uuid:' . wp_generate_uuid4();
	$body['exp']                       = $next_exp;
	return array(
		'headers'  => array(),
		'body'     => (string) wp_json_encode( array( profile_media_jwt( $body ) ) ),
		'response' => array( 'code' => 200 ),
		'cookies'  => array(),
	);
};
foreach ( $filters as $hook => $callback ) {
	add_filter( $hook, $callback, 10, 3 );
}
$sign_priority = has_action( 'transition_post_status', '\Profile\Issue\sign_post' );
remove_action( 'transition_post_status', '\Profile\Issue\sign_post', $sign_priority );

$media_posts = static function () use ( &$requests ): array {
	return array_values(
		array_filter(
			$requests,
			static fn ( $request ) => 'POST' === $request['method'] && in_array( $request['body']['credentialSubject']['type'] ?? null, array( 'Image', 'Video' ), true )
		)
	);
};
$media_post  = static function ( string $type ) use ( $media_posts ): ?array {
	foreach ( $media_posts() as $request ) {
		if ( $type === $request['body']['credentialSubject']['type'] ) {
			return $request['body'];
		}
	}
	return null;
};
$deleted_ids = static function () use ( &$requests ): array {
	$ids = array();
	foreach ( $requests as $request ) {
		if ( 'DELETE' === $request['method'] ) {
			$ids[] = substr( $request['url'], strrpos( $request['url'], '/' ) + 1 );
		}
	}
	return $ids;
};
// 記事の CA だけなら文字列のまま、単体の CA を加えるときは記事の CA を main として配信する.
$with_main  = static fn ( array $article_cas, array ...$media_cas ) => array_merge(
	array(
		array(
			'main'        => true,
			'attestation' => $article_cas[0],
		),
	),
	...$media_cas
);
$payload    = static fn ( string $jwt ) => \Profile\Issue\jwt_payload( $jwt );
$stored_jwt = static fn ( int $id ) => get_post_meta( $id, CAS_META, true )[0] ?? '';

try {
	profile_media_assert( array() === \Profile\MediaCa\pending_deletions(), 'Pending media CA deletions must be empty before the checks.' );
	$admins = get_users(
		array(
			'role'   => 'administrator',
			'number' => 1,
		)
	);
	profile_media_assert( ! empty( $admins ), 'An administrator is required.' );
	wp_set_current_user( $admins[0]->ID );

	$uploads = wp_upload_dir();
	wp_mkdir_p( $uploads['path'] );

	// 画像: 説明が空なので、キャプションを description に使う.
	$image_file = $uploads['path'] . '/profile-media.png';
	$image      = imagecreatetruecolor( 400, 300 );
	imagefill( $image, 0, 0, imagecolorallocate( $image, 200, 80, 40 ) );
	imagepng( $image, $image_file );
	imagedestroy( $image );
	$image_id = wp_insert_attachment(
		array(
			'post_mime_type' => 'image/png',
			'post_title'     => 'Media fixture',
			'post_excerpt'   => 'キャプション',
			'post_content'   => '',
			'post_status'    => 'inherit',
		),
		$image_file,
		0,
		true
	);
	profile_media_assert( ! is_wp_error( $image_id ), 'Could not create the image attachment.' );
	update_post_meta( $image_id, '_wp_attachment_image_alt', 'Alt text' );
	wp_update_attachment_metadata( $image_id, wp_generate_attachment_metadata( $image_id, $image_file ) );

	// 動画: タイトルが空なのでファイル名を name に、HTML を除いた説明を description に使う.
	$video_file = $uploads['path'] . '/profile-media.mp4';
	file_put_contents( $video_file, str_repeat( 'profile media video ', 512 ) );
	$video_id = wp_insert_attachment(
		array(
			'post_mime_type' => 'video/mp4',
			'post_title'     => '',
			'post_content'   => 'Video <b>説明</b> &amp; &lt;more&gt;',
			'post_status'    => 'inherit',
		),
		$video_file,
		0,
		true
	);
	profile_media_assert( ! is_wp_error( $video_id ), 'Could not create the video attachment.' );
	wp_update_attachment_metadata( $video_id, wp_generate_attachment_metadata( $video_id, $video_file ) );

	$fixture_post_id = wp_insert_post(
		array(
			'post_title'   => 'Media CA fixture',
			'post_status'  => 'publish',
			'post_content' => '<!-- wp:image {"id":' . $image_id . ',"sizeSlug":"full"} --><figure class="wp-block-image size-full"><img src="' . esc_url( wp_get_attachment_url( $image_id ) ) . '" alt="" class="wp-image-' . $image_id . '"/></figure><!-- /wp:image -->'
				. '<!-- wp:video {"id":' . $video_id . '} --><figure class="wp-block-video"><video controls src="' . esc_url( wp_get_attachment_url( $video_id ) ) . '"></video></figure><!-- /wp:video -->',
		),
		true
	);
	profile_media_assert( ! is_wp_error( $fixture_post_id ), 'Could not create the post.' );

	// 無効の場合は、記事の CA だけを発行・配信する.
	$result = \Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( 'success' === $result['status'] && 'CAを発行しました。' === $result['message'], 'Article CA issuance failed while media CA is disabled.' );
	profile_media_assert( 1 === count( $requests ) && array() === $media_posts(), 'Media CA was issued while disabled.' );
	$article_cas = get_post_meta( $fixture_post_id, '_profile_post_cas', true )[0];
	profile_media_assert( \Profile\Delivery\get_cas( $fixture_post_id, 1 ) === $article_cas, 'Only the article CA should be delivered while disabled.' );

	// 有効にすると、記事の CA の target に含めた画像と動画に単体の CA を発行する.
	$enabled  = '1';
	$requests = array();
	$result   = \Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( 'success' === $result['status'] && 'CAを発行しました。' === $result['message'], 'Article CA issuance failed: ' . $result['message'] );
	profile_media_assert( 3 === count( $requests ) && 2 === count( $media_posts() ), 'The article and two media CAs should be issued.' );
	$article_targets = array_values(
		array_filter(
			$requests[0]['body']['target'],
			static fn ( $target ) => 'ExternalResourceTargetIntegrity' === $target['type']
		)
	);
	profile_media_assert( 2 === count( $article_targets ), 'The article CA should contain the image and the video.' );

	$image_uca = $media_post( 'Image' );
	$video_uca = $media_post( 'Video' );
	profile_media_assert( null !== $image_uca && null !== $video_uca, 'Image CA and Video CA requests are required.' );
	profile_media_assert( ! isset( $image_uca['credentialSubject']['id'] ), 'A new media CA should not have a CA ID.' );
	profile_media_assert( 'Media fixture' === $image_uca['credentialSubject']['name'], 'The image name should be the attachment title.' );
	profile_media_assert( 'キャプション' === $image_uca['credentialSubject']['description'], 'The image description should fall back to the caption.' );
	profile_media_assert( 'image/png' === $image_uca['credentialSubject']['encodingFormat'], 'The image encoding format should be the MIME type.' );
	profile_media_assert( get_the_date( DATE_RFC3339, $image_id ) === $image_uca['credentialSubject']['dateCreated'], 'The image dateCreated should be the attachment date.' );
	profile_media_assert( \Profile\MediaCa\site_url_pattern( home_url( '/' ) ) === $image_uca['allowedUrl'], 'The allowedUrl should match the whole site.' );
	profile_media_assert( array( $article_targets[0] ) === $image_uca['target'], 'The Image CA target should equal the article CA target.' );
	profile_media_assert( in_array( 'https://originator-profile.org/ns/cip/v1', $image_uca['@context'], true ), 'The media CA should use the CIP context.' );
	profile_media_assert( 'profile-media.mp4' === $video_uca['credentialSubject']['name'], 'The video name should fall back to the file name.' );
	profile_media_assert( 'Video 説明 & <more>' === $video_uca['credentialSubject']['description'], 'The video description should be plain text without losing escaped angle brackets.' );
	profile_media_assert( 'video/mp4' === $video_uca['credentialSubject']['encodingFormat'], 'The video encoding format should be the MIME type.' );
	profile_media_assert( array( $article_targets[1] ) === $video_uca['target'], 'The Video CA target should equal the article CA target.' );
	profile_media_assert( "video.wp-video-{$video_id}" === $video_uca['target'][0]['cssSelector'], 'The Video CA should select the video element.' );

	$article_cas = get_post_meta( $fixture_post_id, '_profile_post_cas', true )[0];
	$image_cas   = get_post_meta( $image_id, CAS_META, true );
	$video_cas   = get_post_meta( $video_id, CAS_META, true );
	profile_media_assert( is_array( $image_cas ) && is_array( $video_cas ) && '' !== get_post_meta( $image_id, DIGEST_META, true ), 'Media CAs were not stored.' );
	profile_media_assert( $with_main( $article_cas, $image_cas, $video_cas ) === \Profile\Delivery\get_cas( $fixture_post_id, 1 ), 'The page CAS should contain the article CA as the main content and both media CAs.' );

	// 単体の CA の処理中に PHP が強制終了しても、記事の CA が未完了とは表示しない.
	profile_media_assert( '' === $status_on_media['failure'], 'The article CA should not be shown as incomplete while media CAs are being issued.' );
	profile_media_assert( 'warning' === $status_on_media['notice']['type'] && str_contains( $status_on_media['notice']['message'], '画像・動画の単体のCAの発行が完了していません' ), 'An interrupted media CA issuance should be shown as a warning.' );
	profile_media_assert( null === \Profile\IssueStatus\get_notice( $fixture_post_id, true ), 'The warning should be cleared after all media CAs are issued.' );

	// 内容が同じで有効期限が十分に残っている単体の CA は、再発行しない.
	$requests = array();
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( 1 === count( $requests ) && array() === $media_posts(), 'Unchanged media CAs should not be reissued.' );

	// 記事の CA より 1 日以上早く有効期限が切れる単体の CA は、内容が同じでも再発行する.
	$image_payload        = $payload( $stored_jwt( $image_id ) );
	$image_ca_id          = $image_payload['credentialSubject']['id'];
	$image_payload['exp'] = time() + HOUR_IN_SECONDS;
	update_post_meta( $image_id, CAS_META, array( profile_media_jwt( $image_payload ) ) );
	$requests = array();
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( 1 === count( $media_posts() ) && ( $media_post( 'Image' )['credentialSubject']['id'] ?? null ) === $image_ca_id, 'A media CA expiring before the article CA should be reissued with the same CA ID.' );

	// 添付ファイルのタイトルを変えると、発行済みの単体の CA を更新する.
	$requests = array();
	wp_update_post(
		array(
			'ID'         => $image_id,
			'post_title' => 'Renamed fixture',
		)
	);
	profile_media_assert( 'Renamed fixture' === ( $media_post( 'Image' )['credentialSubject']['name'] ?? null ), 'Editing the attachment should update the media CA.' );
	profile_media_assert( ( $media_post( 'Image' )['credentialSubject']['id'] ?? null ) === $image_ca_id, 'The updated media CA should keep the CA ID.' );
	profile_media_assert( in_array( $stored_jwt( $image_id ), \Profile\Delivery\get_cas( $fixture_post_id, 1 ), true ), 'The updated media CA should be delivered.' );

	// 記事の CA と target が異なる単体の CA は配信しない.
	$valid_image_cas                   = get_post_meta( $image_id, CAS_META, true );
	$changed                           = $payload( $valid_image_cas[0] );
	$changed['target'][0]['integrity'] = 'sha256-changed';
	update_post_meta( $image_id, CAS_META, array( profile_media_jwt( $changed ) ) );
	profile_media_assert( ! in_array( $stored_jwt( $image_id ), \Profile\Delivery\get_cas( $fixture_post_id, 1 ), true ), 'A media CA with a different target should not be delivered.' );

	// 有効期限が切れた単体の CA は配信しない.
	$expired        = $payload( $valid_image_cas[0] );
	$expired['exp'] = time() - 10;
	update_post_meta( $image_id, CAS_META, array( profile_media_jwt( $expired ) ) );
	profile_media_assert( ! in_array( $stored_jwt( $image_id ), \Profile\Delivery\get_cas( $fixture_post_id, 1 ), true ), 'An expired media CA should not be delivered.' );
	update_post_meta( $image_id, CAS_META, $valid_image_cas );

	// 無効にすると、単体の CA を配信しない.
	$article_cas = get_post_meta( $fixture_post_id, '_profile_post_cas', true )[0];
	$enabled     = '0';
	profile_media_assert( \Profile\Delivery\get_cas( $fixture_post_id, 1 ) === $article_cas, 'Media CAs should not be delivered while disabled.' );
	$enabled = '1';

	// 別の処理が同じ添付ファイルの CA を発行中なら、重複して登録しない.
	global $wpdb;
	$other = new wpdb( DB_USER, DB_PASSWORD, DB_NAME, DB_HOST );
	$lock  = hash( 'sha256', DB_NAME . ':' . $wpdb->prefix . ':media-ca:' . $video_id );
	profile_media_assert( '1' === (string) $other->get_var( $other->prepare( 'SELECT GET_LOCK(%s, 0)', $lock ) ), 'Could not hold the media CA lock.' );
	delete_post_meta( $video_id, DIGEST_META );
	$requests = array();
	profile_media_assert( 'skipped' === \Profile\MediaCa\issue_media_ca( $video_id ) && array() === $requests, 'A locked media CA should not be issued.' );
	$other->get_var( $other->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
	$other->close();

	// 除外すると、発行済みの単体の CA を削除し、配信・発行しない.
	$fields = \Profile\MediaCa\attachment_fields_to_edit( array(), get_post( $image_id ) );
	profile_media_assert( isset( $fields[ EXCLUDED_FIELD ] ) && ! str_contains( $fields[ EXCLUDED_FIELD ]['html'], 'checked' ), 'The exclusion field should be unchecked.' );
	$requests = array();
	\Profile\MediaCa\attachment_fields_to_save( array( 'ID' => $image_id ), array( EXCLUDED_FIELD => '1' ) );
	profile_media_assert( '1' === get_post_meta( $image_id, EXCLUDED_META, true ), 'The exclusion was not saved.' );
	profile_media_assert( 1 === count( $requests ) && 'DELETE' === $requests[0]['method'] && str_ends_with( $requests[0]['url'], '/ca/' . $image_ca_id ), 'The excluded media CA should be deleted from the CA server.' );
	profile_media_assert( '' === get_post_meta( $image_id, CAS_META, true ), 'The excluded media CA should be removed.' );
	$article_cas = get_post_meta( $fixture_post_id, '_profile_post_cas', true )[0];
	profile_media_assert( $with_main( $article_cas, get_post_meta( $video_id, CAS_META, true ) ) === \Profile\Delivery\get_cas( $fixture_post_id, 1 ), 'An excluded media CA should not be delivered.' );
	$requests = array();
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( null === $media_post( 'Image' ) && array() === $deleted_ids(), 'An excluded media CA should not be issued or deleted again.' );
	$fields = \Profile\MediaCa\attachment_fields_to_edit( array(), get_post( $image_id ) );
	profile_media_assert( str_contains( $fields[ EXCLUDED_FIELD ]['html'], 'checked' ), 'The exclusion field should be checked.' );
	\Profile\MediaCa\attachment_fields_to_save( array( 'ID' => $image_id ), array( EXCLUDED_FIELD => '0' ) );
	profile_media_assert( '' === get_post_meta( $image_id, EXCLUDED_META, true ), 'The exclusion was not removed.' );
	\Profile\MediaCa\attachment_fields_to_save( array( 'ID' => $image_id ), array() );
	profile_media_assert( '' === get_post_meta( $image_id, EXCLUDED_META, true ), 'A request without the field should not change the exclusion.' );

	// 単体の CA の発行に失敗しても、記事の CA は発行・配信する.
	$fail_media = true;
	$requests   = array();
	$result     = \Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( 'success' === $result['status'] && str_contains( $result['warning'] ?? '', '画像・動画の単体のCAの一部を発行できませんでした' ), 'A media CA failure should be reported without failing the article.' );
	$article_cas = get_post_meta( $fixture_post_id, '_profile_post_cas', true )[0];
	profile_media_assert( $with_main( $article_cas, get_post_meta( $video_id, CAS_META, true ) ) === \Profile\Delivery\get_cas( $fixture_post_id, 1 ), 'The article CA should be delivered after a media CA failure.' );
	profile_media_assert( 'warning' === ( \Profile\IssueStatus\get_notice( $fixture_post_id, true )['type'] ?? null ), 'A media CA failure should be shown on the edit screen.' );
	profile_media_assert( '' === get_post_meta( $image_id, CAS_META, true ), 'A failed media CA should not be stored.' );
	$fail_media = false;

	// CA サーバーに届かないときに除外すると、配信を止め、次に記事の CA を発行したときに削除を再試行する.
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	$image_ca_id  = $payload( $stored_jwt( $image_id ) )['credentialSubject']['id'];
	$delete_error = 0;
	$requests     = array();
	\Profile\MediaCa\attachment_fields_to_save( array( 'ID' => $image_id ), array( EXCLUDED_FIELD => '1' ) );
	profile_media_assert( array( $image_ca_id ) === $deleted_ids() && array( $image_ca_id ) === \Profile\MediaCa\pending_deletions(), 'A failed deletion should be recorded.' );
	$article_cas = get_post_meta( $fixture_post_id, '_profile_post_cas', true )[0];
	profile_media_assert( $with_main( $article_cas, get_post_meta( $video_id, CAS_META, true ) ) === \Profile\Delivery\get_cas( $fixture_post_id, 1 ), 'An excluded media CA should not be delivered even if the deletion failed.' );
	$requests = array();
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( array( $image_ca_id ) === $deleted_ids() && array( $image_ca_id ) === \Profile\MediaCa\pending_deletions(), 'A deletion that failed again should stay recorded.' );
	$delete_error = null;
	$requests     = array();
	$result       = \Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( 'success' === $result['status'] && array( $image_ca_id ) === $deleted_ids() && array() === \Profile\MediaCa\pending_deletions(), 'Republishing the article should retry the deletion.' );
	$requests = array();
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( array() === $deleted_ids(), 'A completed deletion should not be retried.' );

	// 発行中に除外した場合など、除外した添付ファイルに CA が残っていれば、次の発行で削除する.
	update_post_meta( $image_id, CAS_META, $valid_image_cas );
	$requests = array();
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( array( $payload( $valid_image_cas[0] )['credentialSubject']['id'] ) === $deleted_ids() && '' === get_post_meta( $image_id, CAS_META, true ), 'A media CA left on an excluded attachment should be deleted.' );
	\Profile\MediaCa\attachment_fields_to_save( array( 'ID' => $image_id ), array( EXCLUDED_FIELD => '0' ) );

	// CA サーバーに届かないときに添付ファイルを削除しても、設定を無効にした後の発行で削除を再試行する.
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	$image_ca_id  = $payload( $stored_jwt( $image_id ) )['credentialSubject']['id'];
	$delete_error = 0;
	wp_delete_attachment( $image_id, true );
	$image_id = 0;
	add_option( \Profile\MediaCa\pending_deletion_option( 'urn:uuid:other' ), 'urn:uuid:other', '', false );
	profile_media_assert( array( $image_ca_id, 'urn:uuid:other' ) === \Profile\MediaCa\pending_deletions(), 'The CA ID should be kept after the attachment is deleted.' );
	$requests = array();
	\Profile\MediaCa\retry_pending_deletions();
	profile_media_assert( array( $image_ca_id ) === $deleted_ids(), 'The retry should stop when the CA server is unreachable.' );
	$delete_error = 500;
	$requests     = array();
	\Profile\MediaCa\retry_pending_deletions();
	profile_media_assert( array( $image_ca_id, 'urn:uuid:other' ) === $deleted_ids() && 2 === count( \Profile\MediaCa\pending_deletions() ), 'An HTTP error should not stop the retry of other CAs.' );
	$delete_error = 404;
	$enabled      = '0';
	$requests     = array();
	\Profile\Issue\issue_post( get_post( $fixture_post_id ) );
	profile_media_assert( array( $image_ca_id, 'urn:uuid:other' ) === $deleted_ids() && array() === \Profile\MediaCa\pending_deletions(), 'Missing CAs should be treated as deleted even while media CA is disabled.' );
	$delete_error = null;
	$enabled      = '1';

	// 添付ファイルを削除すると、単体の CA を CA サーバーから削除する.
	$video_ca_id = $payload( $stored_jwt( $video_id ) )['credentialSubject']['id'];
	$requests    = array();
	wp_delete_attachment( $video_id, true );
	$video_id = 0;
	$deletes  = array_values( array_filter( $requests, static fn ( $request ) => 'DELETE' === $request['method'] ) );
	profile_media_assert( 1 === count( $deletes ) && str_ends_with( $deletes[0]['url'], '/ca/' . $video_ca_id ), 'Deleting the attachment should delete the media CA.' );
	profile_media_assert( array() === \Profile\MediaCa\pending_deletions(), 'A successful deletion should not be recorded.' );

	WP_CLI::success( 'Media CA checks passed: disabled, issuance, unchanged skip, expiry reissue, attachment update, target mismatch, expiry, lock, exclusion, failure, interruption, deletion, deletion retry.' );
} finally {
	$delete_error = null;
	if ( $fixture_post_id && ! is_wp_error( $fixture_post_id ) ) {
		wp_delete_post( $fixture_post_id, true );
	}
	foreach ( array( $image_id, $video_id ) as $attachment_id ) {
		if ( $attachment_id && ! is_wp_error( $attachment_id ) ) {
			wp_delete_attachment( $attachment_id, true );
		}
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
