<?php declare(strict_types=1);
use PHPUnit\Framework\TestCase;

if ( ! defined( 'WP_CONTENT_DIR' ) ) {
	define( 'WP_CONTENT_DIR', '/tmp' );
}

require_once __DIR__ . '/../includes/media-ca.php';
use function Profile\MediaCa\attachment_id_from_css_selector;
use function Profile\MediaCa\attachment_targets;
use function Profile\MediaCa\payload_expiry;
use function Profile\MediaCa\site_url_pattern;
use function Profile\Issue\jwt_payload;

// phpcs:disable WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode, WordPress.WP.AlternativeFunctions.json_encode_json_encode -- Fixtures build dummy JWTs.

final class Media_Ca extends TestCase {
	public function test_attachment_id_from_css_selector関数は画像と動画の添付ファイルIDを返す() {
		$this->assertSame( 123, attachment_id_from_css_selector( 'img.wp-image-123' ) );
		$this->assertSame( 456, attachment_id_from_css_selector( 'video.wp-video-456' ) );
	}

	public function test_attachment_id_from_css_selector関数は添付ファイルを表さないセレクターにnullを返す() {
		$this->assertNull( attachment_id_from_css_selector( 'video.wp-image-1' ) );
		$this->assertNull( attachment_id_from_css_selector( 'img.wp-video-1' ) );
		$this->assertNull( attachment_id_from_css_selector( 'img.wp-image-0' ) );
		$this->assertNull( attachment_id_from_css_selector( 'img.wp-image-01' ) );
		$this->assertNull( attachment_id_from_css_selector( 'img.wp-image-1, img.wp-image-2' ) );
		$this->assertNull( attachment_id_from_css_selector( 'div img.wp-image-1' ) );
		$this->assertNull( attachment_id_from_css_selector( 'img.wp-image-abc' ) );
	}

	public function test_attachment_targets関数は添付ファイルのExternalResourceTargetだけを返す() {
		$payload = array(
			'target' => array(
				array(
					'type'        => 'TextTargetIntegrity',
					'integrity'   => 'sha256-text',
					'cssSelector' => 'img.wp-image-9',
				),
				array(
					'type'        => 'ExternalResourceTargetIntegrity',
					'integrity'   => 'sha256-a sha256-b',
					'cssSelector' => 'img.wp-image-10',
				),
				array(
					'type'      => 'ExternalResourceTargetIntegrity',
					'integrity' => 'sha256-no-selector',
				),
				array(
					'type'        => 'ExternalResourceTargetIntegrity',
					'integrity'   => 'sha256-video',
					'cssSelector' => 'video.wp-video-20',
				),
				array(
					'type'        => 'ExternalResourceTargetIntegrity',
					'integrity'   => 'sha256-duplicate',
					'cssSelector' => 'img.wp-image-10',
				),
				array(
					'type'        => 'ExternalResourceTargetIntegrity',
					'integrity'   => 'sha256-other',
					'cssSelector' => 'img.logo',
				),
				'invalid',
			),
		);

		$this->assertSame(
			array(
				10 => array(
					'integrity'    => 'sha256-a sha256-b',
					'css_selector' => 'img.wp-image-10',
				),
				20 => array(
					'integrity'    => 'sha256-video',
					'css_selector' => 'video.wp-video-20',
				),
			),
			attachment_targets( $payload )
		);
	}

	public function test_attachment_targets関数はtargetが無ければ空配列を返す() {
		$this->assertSame( array(), attachment_targets( null ) );
		$this->assertSame( array(), attachment_targets( array() ) );
		$this->assertSame( array(), attachment_targets( array( 'target' => 'invalid' ) ) );
	}

	public function test_payload_expiry関数はexpまたはvalidUntilを返す() {
		$this->assertSame( 1700000000, payload_expiry( array( 'exp' => 1700000000 ) ) );
		$this->assertSame( 1700000000, payload_expiry( array( 'validUntil' => '2023-11-14T22:13:20Z' ) ) );
		$this->assertNull( payload_expiry( array() ) );
		$this->assertNull( payload_expiry( null ) );
		$this->assertNull( payload_expiry( array( 'validUntil' => 'invalid date' ) ) );
	}

	public function test_site_url_pattern関数はサイト全体に一致するURL_Patternを返す() {
		$this->assertSame( 'https://example.com/*', site_url_pattern( 'https://example.com/' ) );
		$this->assertSame( 'https://example.com/*', site_url_pattern( 'https://EXAMPLE.com' ) );
		$this->assertSame( 'http://localhost:9000/*', site_url_pattern( 'http://localhost:9000/' ) );
		$this->assertSame( 'https://example.com/blog/*', site_url_pattern( 'https://example.com/blog' ) );
	}

	public function test_site_url_pattern関数はパスのURL_Patternの構文をエスケープする() {
		$this->assertSame( 'https://example.com/a\\:b\\(c\\)\\*/*', site_url_pattern( 'https://example.com/a:b(c)*/' ) );
	}

	public function test_site_url_pattern関数は解釈できないURLにnullを返す() {
		$this->assertNull( site_url_pattern( '/relative/' ) );
		$this->assertNull( site_url_pattern( '' ) );
	}

	public function test_jwt_payload関数はJWTのペイロードを返す() {
		$encode = static fn ( $value ) => rtrim( strtr( base64_encode( json_encode( $value ) ), '+/', '-_' ), '=' );
		$jwt    = $encode( array( 'alg' => 'none' ) ) . '.' . $encode(
			array(
				'exp'    => 1,
				'target' => array(),
			)
		) . '.sig';

		$this->assertSame(
			array(
				'exp'    => 1,
				'target' => array(),
			),
			jwt_payload( $jwt )
		);
		$this->assertNull( jwt_payload( '' ) );
		$this->assertNull( jwt_payload( 'a.b' ) );
		$this->assertNull( jwt_payload( 'a.!!!.c' ) );
	}
}
