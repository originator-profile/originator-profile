<?php
/** 記事ごとの CA 発行の失敗・未完了・警告の記録と、編集画面での通知 */

namespace Profile\IssueStatus;

require_once __DIR__ . '/delivery.php';
use function Profile\Delivery\is_post_excluded;
use const Profile\Delivery\BLOCKED_META;

require_once __DIR__ . '/ca-storage.php';
use function Profile\Issue\has_post_cas;

/** 直近の CA 発行失敗を保存する投稿メタのキー */
const FAILURE_META = '_profile_ca_issue_failure';

/** 直近に発行した CA の警告（署名の対象から外した動画）を保存する投稿メタのキー */
const WARNING_META = '_profile_ca_issue_warning';

const AJAX_ACTION   = 'profile_ca_issue_status';
const SCRIPT_HANDLE = 'profile-ca-issue-status';

/** 発行失敗の通知の初期化 */
function init() {
	\add_action( 'wp_ajax_' . AJAX_ACTION, '\Profile\IssueStatus\ajax_status' );
	\add_action( 'enqueue_block_editor_assets', '\Profile\IssueStatus\enqueue_assets' );
	\add_action( 'admin_notices', '\Profile\IssueStatus\render_classic_notice' );
}

/**
 * 発行の開始を、未完了の失敗として記録する
 *
 * 実行時間の超過などで PHP が強制終了すると、例外処理も終了時の処理も実行されず結果を記録できない。
 * 先に記録しておき、発行が終わったときに record_result() で置き換える。
 *
 * @param int $post_id 投稿 ID
 * @return mixed 開始前の失敗の記録。restore_failure() に渡す
 */
function record_started( int $post_id ): mixed {
	$previous = \get_post_meta( $post_id, FAILURE_META, true );
	\update_post_meta(
		$post_id,
		FAILURE_META,
		array(
			'message'    => 'CAの発行が完了していません',
			'time'       => time(),
			'incomplete' => true,
		)
	);
	return $previous;
}

/**
 * 失敗の記録を、発行の開始前の状態に戻す
 *
 * @param int   $post_id 投稿 ID
 * @param mixed $previous record_started() の戻り値
 */
function restore_failure( int $post_id, mixed $previous ): void {
	if ( is_array( $previous ) ) {
		\update_post_meta( $post_id, FAILURE_META, $previous );
	} else {
		\delete_post_meta( $post_id, FAILURE_META );
	}
}

/**
 * 発行結果を記録する
 *
 * 失敗は記録し、成功したら消す。スキップ（発行済み・除外など）では、直前の失敗を隠さないよう変更しない。
 * 警告は、発行に成功するたびに最新の内容へ置き換える。
 *
 * @param int   $post_id 投稿 ID
 * @param array $result issue_post() の発行結果
 * @return array 受け取った発行結果
 */
function record_result( int $post_id, array $result ): array {
	if ( 'failed' === $result['status'] ) {
		\update_post_meta(
			$post_id,
			FAILURE_META,
			array(
				'message' => $result['message'],
				'time'    => time(),
			)
		);
	} elseif ( 'success' === $result['status'] ) {
		\delete_post_meta( $post_id, FAILURE_META );
		if ( isset( $result['warning'] ) ) {
			\update_post_meta(
				$post_id,
				WARNING_META,
				array(
					'message' => $result['warning'],
					'time'    => time(),
				)
			);
		} else {
			\delete_post_meta( $post_id, WARNING_META );
		}
	}
	return $result;
}

/**
 * 公開中で、CA発行の対象になっている記事の直近の発行失敗
 *
 * @param int $post_id 投稿 ID
 * @return ?array 失敗していなければ null。message と表示用の日時 time、発行が完了していないかを表す incomplete を含む
 */
function get_failure( int $post_id ): ?array {
	return get_record( $post_id, FAILURE_META );
}

/**
 * 公開中で、CA発行の対象になっている記事の、直近に発行した CA の警告
 *
 * @param int $post_id 投稿 ID
 * @return ?array 警告が無ければ null。message と、表示用の日時 time を含む
 */
function get_warning( int $post_id ): ?array {
	return get_record( $post_id, WARNING_META );
}

/**
 * 公開中で、CA発行の対象になっている記事の記録
 *
 * 除外中の記事には表示しない（記録は残すため、除外を外すと再び表示する）。
 *
 * @param int    $post_id 投稿 ID
 * @param string $meta_key FAILURE_META または WARNING_META
 * @return ?array 記録が無い、または表示しない場合は null
 */
function get_record( int $post_id, string $meta_key ): ?array {
	$post = \get_post( $post_id );
	if ( ! $post instanceof \WP_Post || 'publish' !== $post->post_status ) {
		return null;
	}
	$record = \get_post_meta( $post_id, $meta_key, true );
	if ( ! is_array( $record ) || ! isset( $record['message'], $record['time'] ) ) {
		return null;
	}
	try {
		$excluded = is_post_excluded( $post );
	} catch ( \InvalidArgumentException ) {
		// 除外を判定できない場合は、記録を隠さずに表示する。
		$excluded = false;
	}
	if ( $excluded ) {
		return null;
	}
	return array(
		'message'    => (string) $record['message'],
		'time'       => \wp_date( 'Y-m-d H:i', (int) $record['time'] ),
		'incomplete' => ! empty( $record['incomplete'] ),
	);
}

/**
 * 通知の本文（失敗の内容・CAの配信状態・次の操作）
 *
 * 発行に失敗すると、多くの場合は再発行前に配信を停止しているため、実際の配信状態を添える。
 *
 * @param int   $post_id 投稿 ID
 * @param array $failure get_failure() の結果
 * @param bool  $can_manage 設定を変更できる管理者か
 * @return string 編集画面に表示する通知文
 */
function failure_message( int $post_id, array $failure, bool $can_manage ): string {
	$delivering = ! \get_post_meta( $post_id, BLOCKED_META, true ) && has_post_cas( $post_id );
	$delivery   = $delivering ? 'この記事には以前に発行したCAを配信しています（最新の内容のCAではありません）。' : 'この記事のCAは配信していません。';
	if ( $failure['incomplete'] ) {
		return implode(
			' ',
			array(
				"{$failure['message']}（{$failure['time']} に開始）。発行中か、PHPの実行時間の上限などにより途中で中断した可能性があります。",
				$delivery,
				$can_manage
					? 'しばらく待っても解消しない場合は、PHPの実行時間の上限を延ばすか、動画のサイズの上限を設定したあと、この記事を更新してください。'
					: 'しばらく待っても解消しない場合は、管理者に、この記事とエラー内容を連絡してください。',
			)
		);
	}
	return implode(
		' ',
		array(
			"CAの発行に失敗しました（{$failure['time']}）：{$failure['message']}",
			$delivery,
			$can_manage
				? 'CAサーバーの設定を確認したあと、この記事を更新するとCAを再発行します。'
				: '管理者に、この記事とエラー内容を連絡してください。管理者が設定を確認したあと、この記事を更新するとCAを再発行します。',
		)
	);
}

/**
 * 編集画面に表示する通知
 *
 * 失敗があれば失敗を、無ければ直近に発行した CA の警告を表示する。
 *
 * @param int  $post_id 投稿 ID
 * @param bool $can_manage 設定を変更できる管理者か
 * @return ?array{type: 'error'|'warning', message: string} 通知が無ければ null
 */
function get_notice( int $post_id, bool $can_manage ): ?array {
	$failure = get_failure( $post_id );
	if ( $failure ) {
		return array(
			'type'    => 'error',
			'message' => failure_message( $post_id, $failure, $can_manage ),
		);
	}
	$warning = get_warning( $post_id );
	if ( $warning ) {
		return array(
			'type'    => 'warning',
			'message' => "CAを発行しました（{$warning['time']}）。{$warning['message']}",
		);
	}
	return null;
}

/** 発行の失敗・警告の状態を返す AJAX ハンドラー */
function ajax_status() {
	// phpcs:ignore WordPress.Security.NonceVerification.Missing -- 直後に check_ajax_referer で検証する。
	$post_id = isset( $_POST['post_id'] ) ? (int) $_POST['post_id'] : 0;
	if ( false === \check_ajax_referer( AJAX_ACTION, 'nonce', false ) || $post_id <= 0 || ! \current_user_can( 'edit_post', $post_id ) ) {
		\wp_send_json_error( null, 403 );
	}
	$notice = get_notice( $post_id, \current_user_can( 'manage_options' ) );
	\wp_send_json_success(
		array(
			'post_id' => $post_id,
			'type'    => $notice['type'] ?? null,
			'message' => $notice['message'] ?? null,
		)
	);
}

/** 投稿の編集画面（ブロックエディター）でだけ通知の JavaScript を読み込む */
function enqueue_assets() {
	$screen = \get_current_screen();
	if ( ! $screen || 'post' !== $screen->base ) {
		return;
	}
	$script_file = __DIR__ . '/../assets/issue-status.js';
	\wp_enqueue_script(
		SCRIPT_HANDLE,
		\plugins_url( '../assets/issue-status.js', __FILE__ ),
		array( 'wp-data', 'wp-editor', 'wp-notices' ),
		\file_exists( $script_file ) ? (string) \filemtime( $script_file ) : '1.0.0',
		true
	);
	\wp_localize_script(
		SCRIPT_HANDLE,
		'profileCaIssueStatus',
		array(
			'ajaxUrl'     => \admin_url( 'admin-ajax.php' ),
			'nonce'       => \wp_create_nonce( AJAX_ACTION ),
			// 接続確認は設定を変更できる管理者だけが使える。
			'settingsUrl' => \current_user_can( 'manage_options' ) ? \admin_url( 'options-general.php?page=ca-manager' ) : '',
		)
	);
}

/** クラシックエディターの編集画面で、発行の失敗・警告を通知する（保存のたびに画面が再読み込みされる） */
function render_classic_notice() {
	$screen = \get_current_screen();
	if ( ! $screen || 'post' !== $screen->base || $screen->is_block_editor() ) {
		return;
	}
	$can_manage = \current_user_can( 'manage_options' );
	$post       = \get_post();
	$notice     = $post && \current_user_can( 'edit_post', $post->ID ) ? get_notice( $post->ID, $can_manage ) : null;
	if ( ! $notice ) {
		return;
	}
	?>
		<div id="profile-ca-issue-failure" class="notice notice-<?php echo \esc_attr( $notice['type'] ); ?>">
			<p>
				<?php echo \esc_html( $notice['message'] ); ?>
				<?php if ( $can_manage && 'error' === $notice['type'] ) : ?>
					<a href="<?php echo \esc_url( \admin_url( 'options-general.php?page=ca-manager' ) ); ?>">CAサーバーへの接続確認</a>
				<?php endif; ?>
			</p>
		</div>
	<?php
}
