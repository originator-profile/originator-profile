<?php
/** 画像・動画の未署名 Content Attestation */

namespace Profile\Uca;

require_once __DIR__ . '/debug.php';
use function Profile\Debug\debug;

/**
 * 画像・動画の未署名 Content Attestation (Image CA / Video CA)
 *
 * @link https://docs.originator-profile.org/ja/opb/ca-model/image/
 * @link https://docs.originator-profile.org/ja/opb/ca-model/video/
 */
final class MediaUca {
	/**
	 * 画像・動画の未署名 Content Attestation
	 *
	 * @param string  $issuer CA 発行者
	 * @param string  $type credentialSubject の種別 ('Image' または 'Video')
	 * @param string  $allowed_url 検証対象の文書の URL Pattern
	 * @param string  $locale ロケール
	 * @param string  $integrity 対象の要素の Integrity Metadata
	 * @param string  $css_selector 対象の要素の CSS セレクター
	 * @param string  $name タイトル
	 * @param string  $description 説明 (プレーンテキスト)
	 * @param ?string $subject CA ID
	 * @param ?string $image (optional) サムネイル画像の URL
	 * @param ?string $date_created (optional) 作成日時
	 * @param ?string $date_modified (optional) 最終更新日時
	 * @param array   $creator (optional) 作成者 (list<string>)
	 * @param ?string $encoding_format (optional) MIME タイプ
	 */
	public function __construct(
		public string $issuer,
		public string $type,
		public string $allowed_url,
		public string $locale,
		public string $integrity,
		public string $css_selector,
		public string $name,
		public string $description,
		public ?string $subject = null,
		public ?string $image = null,
		public ?string $date_created = null,
		public ?string $date_modified = null,
		public array $creator = array(),
		public ?string $encoding_format = null,
	) {}

	/**
	 * JSON への変換
	 *
	 * @return string|false JSON
	 */
	public function to_json(): string|false {
		$uca = array(
			'@context'          => array(
				'https://www.w3.org/ns/credentials/v2',
				'https://originator-profile.org/ns/credentials/v1',
				'https://originator-profile.org/ns/cip/v1',
				array(
					'@language' => $this->locale,
				),
			),
			'type'              => array( 'VerifiableCredential', 'ContentAttestation' ),
			'issuer'            => $this->issuer,
			'credentialSubject' => array_filter(
				array(
					'id'             => $this->subject,
					'type'           => $this->type,
					'name'           => $this->name,
					'description'    => $this->description,
					'image'          => $this->image ? array( 'id' => $this->image ) : null,
					'dateCreated'    => $this->date_created,
					'dateModified'   => $this->date_modified,
					'creator'        => empty( $this->creator ) ? null : array_values( $this->creator ),
					'encodingFormat' => $this->encoding_format,
				),
				fn ( mixed $val ) => ! is_null( $val )
			),
			'allowedUrl'        => $this->allowed_url,
			'target'            => array(
				array(
					'type'        => 'ExternalResourceTargetIntegrity',
					'integrity'   => $this->integrity,
					'cssSelector' => $this->css_selector,
				),
			),
		);

		$json = \wp_json_encode( $uca );
		if ( false === $json ) {
			debug( 'Failed to encode media UCA to JSON' );
		}
		return $json;
	}
}
