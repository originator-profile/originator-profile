<?php
/** 投稿閲覧画面 */

namespace Profile\Post;

if ( ! function_exists( 'WP_Filesystem' ) ) {
	require_once ABSPATH . 'wp-admin/includes/file.php';
}
WP_Filesystem();

require_once __DIR__ . '/debug.php';
use function Profile\Debug\debug;

require_once __DIR__ . '/delivery.php';
use function Profile\Delivery\get_cas;
use function Profile\Delivery\external_url;

require_once __DIR__ . '/issue.php';
use function Profile\Issue\valid_integrity_values;
use const Profile\Issue\VIDEO_ATTACHMENT_CLASS_PREFIX;

/** 投稿閲覧画面の初期化 */
function init() {
	\add_action( 'wp_head', '\Profile\Post\cas_script' );
	\add_filter( 'render_block_core/image', '\Profile\Post\block_image', 10, 2 );
	\add_filter( 'render_block_core/video', '\Profile\Post\block_video', 10, 2 );
}

/**
 * Script要素
 */
function cas_script() {
	if ( ! \is_singular() ) {
		debug( 'Not a singular post, skipping CAS script injection' );
		return;
	}

	$post_id = \get_the_ID();
	$page    = \max( 1, \get_query_var( 'page' ) );
	$cas     = get_cas( $post_id, $page );

	if ( ! $cas ) {
		debug( "No CAS found for post ID: {$post_id}, page: {$page}" );
		return;
	}

	$embedded_or_external = \get_option( 'profile_ca_embedded_or_external', 'embedded' );

	switch ( $embedded_or_external ) {
		case 'embedded':
			echo '<script type="application/ca-set+json">' . \wp_json_encode( $cas ) . '</script>' . PHP_EOL;
			break;
		case 'external':
			echo '<script src="' . \esc_url( external_url( $post_id, $page ) ) . '" type="application/ca-set+json"></script>' . PHP_EOL;
			break;
	}
}

/**
 * 画像要素

 * @param string $content ブロックコンテンツ
 * @param array  $block   ブロック
 * @return string ブロックコンテンツ
 */
function block_image( string $content, array $block ): string {
	$id = $block['attrs']['id'] ?? null;

	if ( ! $id ) {
		debug( 'Image block has no ID attribute, skipping integrity injection' );
		return $content;
	}

	$integrity = valid_integrity_values( \get_post_meta( $id, '_profile_attachment_integrity', true ) );

	if ( empty( $integrity ) ) {
		debug( "No valid Integrity metadata found for attachment ID: {$id}" );
		return $content;
	}

	$integrity = \implode( ' ', $integrity );

	return \str_replace( '<img ', '<img integrity="' . \esc_attr( $integrity ) . '" ', $content );
}

/**
 * 動画要素
 *
 * 動画ブロックの video 要素に、添付ファイルの Integrity メタデータを integrity 属性として付与する。
 * 署名時に CSS セレクターで要素を特定できるよう、`wp-video-{添付ID}` クラスも付与する。
 *
 * @param string $content ブロックコンテンツ
 * @param array  $block   ブロック
 * @return string ブロックコンテンツ
 */
function block_video( string $content, array $block ): string {
	$id = (int) ( $block['attrs']['id'] ?? 0 );

	if ( $id <= 0 ) {
		debug( 'Video block has no ID attribute, skipping integrity injection' );
		return $content;
	}

	$integrity = valid_integrity_values( \get_post_meta( $id, '_profile_attachment_integrity', true ) );

	if ( empty( $integrity ) ) {
		debug( "No valid Integrity metadata found for attachment ID: {$id}" );
		return $content;
	}

	$processor = new \WP_HTML_Tag_Processor( $content );

	if ( ! $processor->next_tag( 'video' ) ) {
		debug( "Video block for attachment ID: {$id} has no video element, skipping integrity injection" );
		return $content;
	}

	$processor->set_attribute( 'integrity', \implode( ' ', $integrity ) );
	$processor->add_class( VIDEO_ATTACHMENT_CLASS_PREFIX . $id );

	return $processor->get_updated_html();
}
