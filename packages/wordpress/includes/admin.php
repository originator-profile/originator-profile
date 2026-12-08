<?php
/** 管理者画面 */

namespace Profile\Admin;

require_once __DIR__ . '/config.php';
use const Profile\Config\PROFILE_DEFAULT_CA_SERVER_HOSTNAME;
use const Profile\Config\PROFILE_DEFAULT_CA_TARGET_TYPE;
use const Profile\Config\PROFILE_DEFAULT_CA_TARGET_CSS_SELECTOR;
use const Profile\Config\PROFILE_DEFAULT_CA_TARGET_HTML;
use const Profile\Config\PROFILE_DEFAULT_CA_LOG_DIR;

require_once __DIR__ . '/exclusion.php';
use function Profile\Exclusion\parse_rules;
use function Profile\Exclusion\is_excluded;
use function Profile\Exclusion\parse_absolute_url;

// 設定画面で接続確認の表示 (render) に使う。フックの登録 (init) は ca-manager.php で行う。
require_once __DIR__ . '/diagnostics.php';

require_once __DIR__ . '/settings-check.php';
use function Profile\SettingsCheck\render_notice as render_settings_notice;

require_once __DIR__ . '/media-ca.php';
use const Profile\MediaCa\ENABLED_OPTION as MEDIA_CA_ENABLED_OPTION;

/** 管理者画面の初期化 */
function init() {
	\add_action( 'admin_menu', '\Profile\Admin\add_options_page' );
	\add_action( 'admin_init', '\Profile\Admin\register_settings' );
	\add_action(
		'admin_post_profile_ca_download_log',
		function () {
			global $wp_filesystem;
			if ( ! $wp_filesystem ) {
				require_once ABSPATH . 'wp-admin/includes/file.php';
				WP_Filesystem();
			}
			if ( ! current_user_can( 'manage_options' ) ) {
				wp_die( '権限がありません。' );
			}
			check_admin_referer( 'profile_ca_download_log' );
			$upload_dir = wp_upload_dir();
			$log_file   = $upload_dir['basedir'] . '/' . PROFILE_DEFAULT_CA_LOG_DIR . '/ca-manager-debug.log';

			if ( ! $wp_filesystem->exists( $log_file ) ) {
				wp_die( 'ログファイルが存在しません。' );
			}

			$contents      = $wp_filesystem->get_contents( $log_file );
			$contents_safe = preg_replace( '/[\x00-\x08\x0B\x0C\x0E-\x1F]+/', '', $contents );
			if ( false === $contents_safe ) {
				wp_die( 'ログファイルを読み込めませんでした。' );
			}
			header( 'Content-Type: application/octet-stream' );
			header( 'Content-Disposition: attachment; filename="ca-manager-debug.log"' );
			header( 'Content-Length: ' . strlen( $contents_safe ) );
			header( 'X-Content-Type-Options: nosniff' );
			// phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
			echo $contents_safe;
			exit;
		}
	);
	\add_action(
		'update_option_profile_ca_log_option',
		function ( $old_value, $value ) {
			global $wp_filesystem;
			if ( ! $wp_filesystem ) {
				require_once ABSPATH . 'wp-admin/includes/file.php';
				WP_Filesystem();
			}
			if ( '0' === $value ) {
				$upload_dir = wp_upload_dir();
				$log_file   = $upload_dir['basedir'] . '/' . PROFILE_DEFAULT_CA_LOG_DIR . '/ca-manager-debug.log';
				if ( $wp_filesystem->exists( $log_file ) ) {
					wp_delete_file( $log_file );
				}
			}
		},
		10,
		2
	);
}

/** 設定画面の追加 */
function add_options_page() {
	$hook = \add_options_page( 'CA Manager', 'CA Manager', 'manage_options', 'ca-manager', '\Profile\Admin\settings_page' );
	if ( $hook ) {
		\add_action( 'load-' . $hook, '\Profile\Admin\validate_exclusion_request' );
	}
}

/** HTML送信前に判定リクエストのnonceを検証する。 */
function validate_exclusion_request() {
	if ( isset( $_POST['profile_ca_check_url'] ) ) {
		\check_admin_referer( 'profile_ca_check_exclusion' );
	}
}

/** 設定項目の追加 */
function register_settings() {
	\register_setting(
		'ca-manager-exclusion',
		'profile_ca_excluded_urls',
		array(
			'type'              => 'array',
			'default'           => array(),
			'sanitize_callback' => '\Profile\Admin\sanitize_excluded_urls',
		)
	);
	\register_setting( 'ca-manager', 'profile_ca_server_hostname', array( 'default' => PROFILE_DEFAULT_CA_SERVER_HOSTNAME ) );
	\register_setting( 'ca-manager', 'profile_ca_issuer_id' );
	\register_setting( 'ca-manager', 'profile_ca_server_admin_secret' );
	\register_setting( 'ca-manager', 'profile_ca_target_type', array( 'default' => PROFILE_DEFAULT_CA_TARGET_TYPE ) );
	\register_setting( 'ca-manager', 'profile_ca_target_css_selector', array( 'default' => PROFILE_DEFAULT_CA_TARGET_CSS_SELECTOR ) );
	\register_setting( 'ca-manager', 'profile_ca_target_html', array( 'default' => PROFILE_DEFAULT_CA_TARGET_HTML ) );
	\register_setting( 'ca-manager', 'profile_ca_embedded_or_external', array( 'default' => 'embedded' ) );
	\register_setting( 'ca-manager', 'profile_ca_log_option', array( 'default' => '0' ) );
	\register_setting(
		'ca-manager',
		MEDIA_CA_ENABLED_OPTION,
		array(
			'default'           => '0',
			'sanitize_callback' => static fn ( $value ) => '1' === (string) $value ? '1' : '0',
		)
	);
	\add_settings_section( 'profile_settings', '設定', '\Profile\Admin\profile_settings_section', 'ca-manager' );
	\add_settings_field( 'profile_ca_issuer_id', 'CA issuer\'s Originator Profile ID', '\Profile\Admin\profile_ca_issuer_id_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( 'profile_ca_server_hostname', 'CAサーバーホスト名', '\Profile\Admin\profile_ca_server_hostname_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( 'profile_ca_server_admin_secret', '認証情報', '\Profile\Admin\profile_ca_server_admin_secret_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( 'profile_ca_target_type', '検証対象の種別', '\Profile\Admin\profile_ca_target_type_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( 'profile_ca_target_css_selector', '検証対象要素CSSセレクター', '\Profile\Admin\profile_ca_target_css_selector_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( 'profile_ca_target_html', '検証対象要素の存在するHTML', '\Profile\Admin\profile_ca_target_html_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( 'profile_ca_embedded_or_external', 'CA Presentation Type', '\Profile\Admin\profile_ca_embedded_or_external_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( MEDIA_CA_ENABLED_OPTION, '画像・動画の単体のCA', '\Profile\Admin\profile_ca_media_ca_enabled_field', 'ca-manager', 'profile_settings' );
	\add_settings_field( 'profile_ca_log_option', 'ログの出力設定', '\Profile\Admin\profile_ca_log_option_field', 'ca-manager', 'profile_settings' );
}

/** 設定画面 */
function settings_page() {
	?>
		<div class="wrap">
			<h1>CA Manager</h1>
			<?php render_settings_notice(); ?>
			<p><a href="<?php echo \esc_url( \admin_url( 'tools.php?page=ca-manager-bulk' ) ); ?>">既存記事のCA一括発行</a></p>
			<?php exclusion_settings(); ?>
			<form id="profile-ca-settings" method="post" action="options.php">
				<?php \settings_fields( 'ca-manager' ); ?>
				<?php \do_settings_sections( 'ca-manager' ); ?>
				<?php \submit_button(); ?>
			</form>
			<?php \Profile\Diagnostics\render(); ?>
		</div>
	<?php
}

/**
 * 除外ルールを検証し、不正な入力では保存済み設定を維持する。
 *
 * @param mixed $value 改行区切りのルール、または検証済み配列。
 * @return mixed 検証済みルール、または保存済み設定。
 */
function sanitize_excluded_urls( $value ) {
	try {
		return parse_rules( $value );
	} catch ( \InvalidArgumentException $error ) {
		\add_settings_error( 'profile_ca_excluded_urls', 'invalid_exclusion_rules', \esc_html( $error->getMessage() . ' 保存済みの除外設定を維持しました。' ) );
		return \get_option( 'profile_ca_excluded_urls', array() );
	}
}

/** 除外設定と、保存済みルールによるURL判定フォーム。 */
function exclusion_settings() {
	$rules           = \get_option( 'profile_ca_excluded_urls', array() );
	$rules_text      = is_array( $rules ) ? implode( "\n", array_filter( $rules, 'is_string' ) ) : '';
	$check_url       = '';
	$check_text      = '';
	$check_error     = false;
	$check_url_error = false;
	if ( isset( $_POST['profile_ca_check_url'] ) ) {
		\check_admin_referer( 'profile_ca_check_exclusion' );
		// URLは下の共通判定処理で検証する。%エンコードを除去せず、実際の発行時と同じ文字列で照合する。
		// phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized
		$check_url = is_string( $_POST['profile_ca_check_url'] ) ? \wp_unslash( $_POST['profile_ca_check_url'] ) : '';
		try {
			if ( ! is_array( $rules ) ) {
				$check_text  = '保存済みの除外設定が不正です。設定を保存し直してください。';
				$check_error = true;
			} else {
				$check_text = is_excluded( $check_url, $rules )
					? '除外対象です。'
					: '除外対象ではありません。';
			}
		} catch ( \InvalidArgumentException $error ) {
			$check_text  = $error->getMessage();
			$check_error = true;
			try {
				parse_absolute_url( $check_url, false );
			} catch ( \InvalidArgumentException $url_error ) {
				$check_url_error = true;
			}
		}
	}
	?>
	<section aria-labelledby="profile-ca-exclusion-heading">
		<h2 id="profile-ca-exclusion-heading">CA発行対象の除外</h2>
		<?php \settings_errors( 'profile_ca_excluded_urls' ); ?>
		<form method="post" action="options.php">
			<?php \settings_fields( 'ca-manager-exclusion' ); ?>
			<p><label for="profile_ca_excluded_urls">除外するURL・パターン（1行に1件）</label></p>
			<textarea id="profile_ca_excluded_urls" name="profile_ca_excluded_urls" rows="6" class="large-text code" aria-describedby="profile-ca-exclusion-help"><?php echo \esc_textarea( $rules_text ); ?></textarea>
			<div id="profile-ca-exclusion-help">
				<p>例：<code>/blog/*</code> は直下の記事、<code>/blog/**</code> は下の階層も除外します。公開URL全体や <code>/?p=123</code> も指定できます。</p>
				<p>末尾の / は区別しません。大文字・小文字とクエリ文字列は区別します。分割記事は代表URLで判定します。</p>
				<p>保存すると対象記事のCA発行・配信を停止します。除外解除後は、記事を更新し、全ページのCA再発行が成功すると配信を再開します。</p>
				<p>CDN・ページキャッシュを利用している場合は、設定変更後に対象ページとCAのキャッシュを削除してください。</p>
			</div>
			<?php \submit_button( '除外設定を保存', 'primary', 'save_excluded_urls' ); ?>
		</form>
		<form method="post">
			<?php \wp_nonce_field( 'profile_ca_check_exclusion' ); ?>
			<p><label for="profile_ca_check_url">判定する公開URL（パーマリンク）</label></p>
			<input type="text" inputmode="url" id="profile_ca_check_url" name="profile_ca_check_url" class="large-text" value="<?php echo \esc_attr( $check_url ); ?>" placeholder="<?php echo \esc_attr( \home_url( '/?p=123' ) ); ?>" aria-describedby="profile-ca-check-url-help<?php echo $check_url_error ? ' profile-ca-check-url-error' : ''; ?>"<?php echo $check_url_error ? ' aria-invalid="true"' : ''; ?> required>
			<p id="profile-ca-check-url-help">保存済みのルールで判定します。記事や設定は変更しません。</p>
			<?php \submit_button( 'URLを判定', 'secondary', 'check_exclusion', false ); ?>
		</form>
		<?php if ( '' !== $check_text ) : ?>
			<div<?php echo $check_url_error ? ' id="profile-ca-check-url-error"' : ''; ?> role="status" class="notice <?php echo $check_error ? 'notice-error' : 'notice-info'; ?> inline"><p><?php echo \esc_html( $check_text ); ?></p></div>
		<?php endif; ?>
	</section>
	<?php
}

/** 設定セクション */
function profile_settings_section() {
	?>
		<p>これらの設定が完了しないと Content Attestation (CA) の発行機能は正しく動作しません。正しく設定が反映されると、それ以降に更新した投稿と新規投稿は自動的にCAサーバーに送信されます。</p>
		<p>
			<strong>⚠️ 重要な注意事項：</strong>
			WordPressの
			<a
				href="<?php echo \esc_url( \get_admin_url( null, 'options-permalink.php' ) ); ?>"
				target="_blank"
			>
				パーマリンク設定
			</a>
			を変更すると、各記事のURLが変更されるため、既に発行済みのCAは無効となります。
			パーマリンク設定を運用開始後に変更することは避けてください。
			もしパーマリンク設定を変更した場合は、全ての投稿を再度更新（編集・保存）してCAを再発行してください。
		</p>
	<?php
}

/** CA issuer's OP IDフィールド */
function profile_ca_issuer_id_field() {
	?>
		<input
			name="profile_ca_issuer_id"
			value="<?php echo \esc_attr( \get_option( 'profile_ca_issuer_id' ) ); ?>"
			title="自身のOriginator Profile IDを入力してください (例: dns:media.example.com)"
			placeholder="dns:media.example.com"
			required
			style="width: 320px;"
		>
	<?php
}

/** CAサーバーホスト名フィールド */
function profile_ca_server_hostname_field() {
	?>
		<input
			name="profile_ca_server_hostname"
			value="<?php echo \esc_attr( \get_option( 'profile_ca_server_hostname' ) ); ?>"
			title="有効なドメイン名を入力してください (例: playground.originator-profile.org)"
			placeholder="<?php echo \esc_attr( PROFILE_DEFAULT_CA_SERVER_HOSTNAME ); ?>"
			required
			style="width: 320px;"
		>
	<?php
}

/** CAサーバー認証情報フィールド */
function profile_ca_server_admin_secret_field() {
	?>
		<input
			name="profile_ca_server_admin_secret"
			value="<?php echo \esc_attr( \get_option( 'profile_ca_server_admin_secret' ) ); ?>"
			title="Content Attestation サーバーへのアクセスに必要な認証情報を入力してください"
			type="password"
			autocomplete="off"
			required
			style="width: 320px;"
		>
	<?php
}

/** 検証対象の種別フィールド */
function profile_ca_target_type_field() {
	?>
		<input
			name="profile_ca_target_type"
			value="<?php echo \esc_attr( \get_option( 'profile_ca_target_type' ) ); ?>"
			list="target_integrity_type"
			title="検証対象の種別を入力してください (例: TextTargetIntegrity)"
			placeholder="<?php echo \esc_attr( PROFILE_DEFAULT_CA_TARGET_TYPE ); ?>"
			required
			style="width: 320px;"
		>
		<datalist id="target_integrity_type">
			<option>HtmlTargetIntegrity</option>
			<option>TextTargetIntegrity</option>
			<option value="VisibleTextTargetIntegrity">VisibleTextTargetIntegrity (deprecated)</option>
		</datalist>
	<?php
}

/** 検証対象要素CSSセレクターフィールド */
function profile_ca_target_css_selector_field() {
	?>
		<input
			name="profile_ca_target_css_selector"
			value="<?php echo \esc_attr( \get_option( 'profile_ca_target_css_selector' ) ); ?>"
			title="CSS セレクターを入力してください"
			placeholder="<?php echo \esc_attr( PROFILE_DEFAULT_CA_TARGET_CSS_SELECTOR ); ?>"
			required
			style="width: 320px;"
		>
	<?php
}

/** 検証対象要素の存在するHTML */
function profile_ca_target_html_field() {
	?>
		<textarea
			name="profile_ca_target_html"
			title="%CONTENT% → WordPress post content after applying apply_filters()"
			style="font-family: monospace;"
			rows="6"
		><?php echo \esc_html( \get_option( 'profile_ca_target_html' ) ); ?></textarea>
	<?php
}

/** CA Presentation Type フィールド*/
function profile_ca_embedded_or_external_field() {
	$format = \get_option( 'profile_ca_embedded_or_external', 'embedded' );

	?>
	<p>
		<label for="embedded" class="radio-item">
		<input
			type="radio"
			id="embedded"
			name="profile_ca_embedded_or_external"
			value="embedded"
			title="CASをHTML内に埋め込みます"
			<?php checked( $format, 'embedded' ); ?>
		/>
		Embedded (HTML内にJSONを埋め込む)</label>
	</p>
	<p>
		<label for="external" class="radio-item">
		<input
			type="radio"
			id="external"
			name="profile_ca_embedded_or_external"
			value="external"
			title="CASをREST APIのURLで参照します リクエストごとに配信可否を確認します"
			<?php checked( $format, 'external' ); ?>
		/>
		External (URLで参照)</label>
	</p>
	<?php
}

/** 画像・動画の単体のCAフィールド */
function profile_ca_media_ca_enabled_field() {
	$enabled = '1' === (string) \get_option( MEDIA_CA_ENABLED_OPTION, '0' );
	?>
	<p>
		<label for="profile_ca_media_ca_enabled_false" class="radio-item">
		<input
			type="radio"
			id="profile_ca_media_ca_enabled_false"
			name="<?php echo \esc_attr( MEDIA_CA_ENABLED_OPTION ); ?>"
			value="0"
			<?php checked( $enabled, false ); ?>
		/>
		無効化</label>
	</p>
	<p>
		<label for="profile_ca_media_ca_enabled_true" class="radio-item">
		<input
			type="radio"
			id="profile_ca_media_ca_enabled_true"
			name="<?php echo \esc_attr( MEDIA_CA_ENABLED_OPTION ); ?>"
			value="1"
			<?php checked( $enabled, true ); ?>
		/>
		有効化</label>
	</p>
	<p class="description">
		有効にすると、記事の公開・更新時に、記事のCAの対象に含めた画像ブロックの画像と動画ブロックの動画に、単体のCA（Image CA / Video CA）を発行します。
		単体のCAは、その画像や動画を掲載した記事のページのCASに加えて配信します。
	</p>
	<p class="description">
		他者が権利を持つ素材など、自社名義で署名しないメディアは、メディアライブラリの添付ファイルの詳細で「単体の CA」を「発行しない」にしてください。
		既存の記事の画像・動画に発行するには、一括発行の対象で「全件（既存CAを再発行）」を選んでください。
	</p>
	<?php
}

/** ログの出力設定フィールド */
function profile_ca_log_option_field() {
	?>
	<p>
		<label for="profile_ca_log_option_false" class="radio-item">
		<input
			type="radio"
			id="profile_ca_log_option_false"
			name="profile_ca_log_option"
			value="0"
			title="ログ出力を無効にします"
			<?php checked( \get_option( 'profile_ca_log_option' ), '0' ); ?>
		/>
		無効化</label>
	</p>
	<p>
		<label for="profile_ca_log_option_true" class="radio-item">
		<input
			type="radio"
			id="profile_ca_log_option_true"
			name="profile_ca_log_option"
			value="1"
			title="ログ出力を有効にします"
			<?php checked( \get_option( 'profile_ca_log_option' ), '1' ); ?>
		/>
		有効化</label>
		<?php
		if ( \get_option( 'profile_ca_log_option' ) === '1' ) {
			global $wp_filesystem;
			if ( ! $wp_filesystem ) {
				require_once ABSPATH . 'wp-admin/includes/file.php';
				WP_Filesystem();
			}
			$upload_dir = wp_upload_dir();
			$log_file   = $upload_dir['basedir'] . '/' . PROFILE_DEFAULT_CA_LOG_DIR . '/ca-manager-debug.log';
			if ( $wp_filesystem->exists( $log_file ) ) {
				$url = wp_nonce_url(
					admin_url( 'admin-post.php?action=profile_ca_download_log' ),
					'profile_ca_download_log'
				);
				echo '<p><a class="button button-secondary" href="' . esc_url( $url ) . '">ログをダウンロード</a></p>';
			} else {
				echo '<p>ログファイルはまだ存在しません。</p>';
			}
		}
		?>
	</p>
	<?php
}

/**
 * Plugin links
 *
 * @param array $actions プラグインアクションリンク
 */
function add_action_links( array $actions ) {
	$menu_settings_url = '<a href="' . \get_admin_url( null, '/options-general.php?page=ca-manager' ) . '">設定</a>';
	$menu_auth_url     = '<a href="' . \esc_url( \add_query_arg( \Profile\CasApiOidcCallback\OIDC_CALLBACK_ENDPOINT, '1', \home_url( '/' ) ) ) . '" target="_blank">API認証(OIDC)</a>';

	array_unshift( $actions, $menu_auth_url );
	array_unshift( $actions, $menu_settings_url );

	return $actions;
}
