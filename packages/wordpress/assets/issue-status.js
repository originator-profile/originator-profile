(function () {
  "use strict";

  const NOTICE_ID = "profile-ca-issue-failure";

  function start() {
    const config = window.profileCaIssueStatus || {};
    const { select, dispatch, subscribe } = window.wp.data;
    const editor = () => select("core/editor");

    // 開いたときと保存後の問い合わせが前後して返っても、最新の問い合わせの結果だけを反映する。
    let latestRequest = 0;

    async function refresh(postId) {
      const request = ++latestRequest;
      try {
        const response = await fetch(config.ajaxUrl, {
          method: "POST",
          credentials: "same-origin",
          body: new URLSearchParams({
            action: "profile_ca_issue_status",
            nonce: config.nonce,
            post_id: String(postId),
          }),
        });
        const payload = await response.json();
        if (
          request !== latestRequest ||
          !payload.success ||
          payload.data.post_id !== editor().getCurrentPostId()
        ) {
          return;
        }
        const notices = dispatch("core/notices");
        if (payload.data.message) {
          const type = payload.data.type === "warning" ? "warning" : "error";
          notices.createNotice(type, payload.data.message, {
            id: NOTICE_ID,
            isDismissible: true,
            // 警告は発行に成功しているため、接続確認は案内しない。
            actions:
              type === "error" && config.settingsUrl
                ? [{ label: "CAサーバーへの接続確認", url: config.settingsUrl }]
                : [],
          });
        } else {
          notices.removeNotice(NOTICE_ID);
        }
      } catch {
        // 通知は補助的な情報のため、取得できなくても編集は続けられる。
      }
    }

    // 編集画面を開いたとき（投稿 ID が決まったとき）と、保存が終わるたびに確認する。
    // CA は公開・更新の保存処理の中で発行されるため、保存の完了後には結果が記録されている。
    let currentPostId = null;
    let wasSaving = false;
    subscribe(function () {
      const postId = editor().getCurrentPostId();
      const saving = editor().isSavingPost() && !editor().isAutosavingPost();
      if (postId && postId !== currentPostId) {
        currentPostId = postId;
        void refresh(postId);
      } else if (postId && wasSaving && !saving) {
        void refresh(postId);
      }
      wasSaving = saving;
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
