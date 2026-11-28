import { MODULE_ID, WhisperStore } from "./store.js";

const { ApplicationV2 } = foundry.applications.api;

export class WhisperApp extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "gm-whispers-app",
    classes: ["gm-whispers-window"],
    tag: "section",
    window: {
      title: "GM Whisper",
      icon: "fa-solid fa-comments",
      resizable: true,
      minimizable: true,
      popOut: true
    },
    position: {
      width: 640,
      height: 480
    }
  };

  constructor(options = {}) {
    super(options);
    this.activeThreadId = options.threadId ?? null;
    this.speakerMode = "user";
    this._draftText = "";
    this._shouldAutoScroll = true;
  }

  /**
   * Open the window directly to a specific thread (or toggle if no thread specified).
   * @param {string} [threadId]
   */
  async openThread(threadId) {
    if (threadId) {
      this.activeThreadId = threadId;
      this._shouldAutoScroll = true;
    }
    if (!this.rendered) {
      await this.render({ force: true });
    } else {
      await this.render();
      this.bringToFront();
    }
  }

  async _prepareContext(_options) {
    const threads = WhisperStore.getVisibleThreads();

    if (!this.activeThreadId || !threads.some((t) => t.id === this.activeThreadId)) {
      const firstUnread = threads.find((t) => t.unreadCount > 0);
      this.activeThreadId = firstUnread?.id ?? threads[0]?.id ?? null;
    }

    const activeThread = threads.find((t) => t.id === this.activeThreadId) ?? null;
    if (activeThread && activeThread.unreadCount > 0) {
      await WhisperStore.markThreadRead(activeThread.id);
      activeThread.unreadCount = 0;
    }

    const speaker = WhisperStore.resolveSpeaker(this.speakerMode);
    const hasCharacterOption = Boolean(
      (canvas.tokens?.controlled?.[0]?.actor?.isOwner && canvas.tokens.controlled[0].actor) ||
      game.user.character
    );

    if (!hasCharacterOption && this.speakerMode === "character") {
      this.speakerMode = "user";
    }

    return {
      isGM: game.user.isGM,
      threads,
      activeThread,
      speaker,
      speakerMode: this.speakerMode,
      hasCharacterOption
    };
  }

  async _renderHTML(context, _options) {
    // Preserve in-progress composer draft and scroll state across re-renders
    const existingInput = this.element?.querySelector(".gmw-input");
    if (existingInput) {
      this._draftText = existingInput.value;
    }
    const existingFeed = this.element?.querySelector(".gmw-messages");
    if (existingFeed) {
      const distanceFromBottom =
        existingFeed.scrollHeight - existingFeed.scrollTop - existingFeed.clientHeight;
      this._shouldAutoScroll = distanceFromBottom < 48;
    }

    const root = document.createElement("div");
    root.className = "gmw-container";
    root.innerHTML = this.#buildTemplate(context);
    return root;
  }

  _replaceHTML(result, content, _options) {
    content.replaceChildren(result);
    this.#bindEvents(content);

    const input = content.querySelector(".gmw-input");
    if (input) {
      input.value = this._draftText;
    }

    const feed = content.querySelector(".gmw-messages");
    if (feed && this._shouldAutoScroll) {
      feed.scrollTop = feed.scrollHeight;
    }
  }

  #buildTemplate({ isGM, threads, activeThread, speaker, speakerMode, hasCharacterOption }) {
    const showSidebar = isGM || threads.length > 1;

    const threadItemsHtml = threads
      .map((t) => {
        const isActive = t.id === activeThread?.id;
        const icon = t.type === "group" ? "fa-users" : "fa-user";
        const badge =
          t.unreadCount > 0
            ? `<span class="gmw-thread-badge">${t.unreadCount}</span>`
            : "";
        return `
          <button type="button"
                  class="gmw-thread-item ${isActive ? "is-active" : ""}"
                  data-action="select-thread"
                  data-thread-id="${t.id}">
            <i class="fa-solid ${icon}"></i>
            <span class="gmw-thread-title">${foundry.utils.escapeHTML(t.title)}</span>
            ${badge}
          </button>
        `;
      })
      .join("");

    const sidebarHtml = showSidebar
      ? `
        <aside class="gmw-sidebar">
          <div class="gmw-sidebar-header">
            <span>Threads</span>
            ${
              isGM
                ? `<button type="button" class="gmw-icon-btn" data-action="create-group" title="New Group Thread">
                     <i class="fa-solid fa-plus"></i> Group
                   </button>`
                : ""
            }
          </div>
          <div class="gmw-thread-list">
            ${threadItemsHtml || `<div class="gmw-empty-hint">No threads available.</div>`}
          </div>
        </aside>
      `
      : "";

    const headerActionsHtml = activeThread
      ? `
        <div class="gmw-header-actions">
          ${
            isGM
              ? `
                <button type="button" class="gmw-icon-btn" data-action="export-thread" title="Export Transcript (.md)">
                  <i class="fa-solid fa-file-export"></i>
                </button>
                <button type="button" class="gmw-icon-btn is-danger" data-action="clear-thread" title="Clear Thread History">
                  <i class="fa-solid fa-eraser"></i>
                </button>
                ${
                  activeThread.type === "group"
                    ? `<button type="button" class="gmw-icon-btn is-danger" data-action="delete-group" title="Delete Group Thread">
                         <i class="fa-solid fa-trash"></i>
                       </button>`
                    : ""
                }
              `
              : ""
          }
        </div>
      `
      : "";

    const messagesHtml = activeThread
      ? activeThread.messages.length
        ? activeThread.messages
            .map((msg) => {
              const isMine = msg.senderId === game.user.id;
              const timeStr = this.#formatTimestamp(msg.timestamp);
              const body = msg.enrichedHtml || foundry.utils.escapeHTML(msg.rawText);
              return `
                <article class="gmw-msg ${isMine ? "is-mine" : "is-theirs"}">
                  <img class="gmw-avatar" src="${foundry.utils.escapeHTML(msg.senderImg)}" alt="" />
                  <div class="gmw-msg-body">
                    <header class="gmw-msg-meta">
                      <strong class="gmw-sender" style="color: ${foundry.utils.escapeHTML(msg.senderColor)}">
                        ${foundry.utils.escapeHTML(msg.senderName)}
                      </strong>
                      <time class="gmw-time" title="${new Date(msg.timestamp).toLocaleString()}">
                        ${timeStr}
                      </time>
                    </header>
                    <div class="gmw-msg-content">${body}</div>
                  </div>
                </article>
              `;
            })
            .join("")
        : `<div class="gmw-empty-state">No messages yet. Send a private note below.</div>`
      : `<div class="gmw-empty-state">Waiting for GM thread setup...</div>`;

    const speakerToggleHtml = hasCharacterOption
      ? `
        <button type="button"
                class="gmw-speaker-pill ${speakerMode === "character" ? "is-character" : ""}"
                data-action="toggle-speaker"
                title="Switch between Player/GM name and Active Character">
          <img src="${foundry.utils.escapeHTML(speaker.img)}" alt="" />
          <span>${foundry.utils.escapeHTML(speaker.name)}</span>
          <i class="fa-solid fa-repeat"></i>
        </button>
      `
      : `
        <div class="gmw-speaker-pill is-static">
          <img src="${foundry.utils.escapeHTML(speaker.img)}" alt="" />
          <span>${foundry.utils.escapeHTML(speaker.name)}</span>
        </div>
      `;

    return `
      ${sidebarHtml}
      <div class="gmw-main">
        <header class="gmw-thread-header">
          <div class="gmw-active-title">
            <i class="fa-solid ${activeThread?.type === "group" ? "fa-users" : "fa-lock"}"></i>
            <span>${foundry.utils.escapeHTML(activeThread?.title ?? "Private Messages")}</span>
          </div>
          ${headerActionsHtml}
        </header>

        <div class="gmw-messages" role="log" aria-live="polite">
          ${messagesHtml}
        </div>

        <footer class="gmw-composer ${!activeThread ? "is-disabled" : ""}">
          <div class="gmw-composer-top">
            ${speakerToggleHtml}
            <span class="gmw-hint">Supports [[rolls]] &amp; @UUID drop</span>
          </div>
          <div class="gmw-composer-row">
            <textarea class="gmw-input"
                      rows="2"
                      placeholder="Write a private message... (Enter to send, Shift+Enter for newline)"
                      ${!activeThread ? "disabled" : ""}></textarea>
            <button type="button"
                    class="gmw-send-btn"
                    data-action="send-message"
                    title="Send Message"
                    ${!activeThread ? "disabled" : ""}>
              <i class="fa-solid fa-paper-plane"></i>
            </button>
          </div>
        </footer>
      </div>
    `;
  }

  #bindEvents(root) {
    root.querySelectorAll("[data-action]").forEach((el) => {
      el.addEventListener("click", async (ev) => {
        const action = el.dataset.action;
        if (action === "select-thread") {
          this.activeThreadId = el.dataset.threadId;
          this._shouldAutoScroll = true;
          await this.render();
        } else if (action === "toggle-speaker") {
          this.speakerMode = this.speakerMode === "user" ? "character" : "user";
          await this.render();
        } else if (action === "send-message") {
          await this.#handleSend();
        } else if (action === "create-group") {
          await this.#handleCreateGroup();
        } else if (action === "clear-thread") {
          await this.#handleClearThread();
        } else if (action === "delete-group") {
          await this.#handleDeleteGroup();
        } else if (action === "export-thread") {
          if (this.activeThreadId) {
            WhisperStore.exportThreadMarkdown(this.activeThreadId);
          }
        }
      });
    });

    const input = root.querySelector(".gmw-input");
    if (input) {
      input.addEventListener("keydown", async (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey) {
          ev.preventDefault();
          await this.#handleSend();
        }
      });

      input.addEventListener("input", () => {
        this._draftText = input.value;
      });

      input.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        input.classList.add("is-dragover");
      });

      input.addEventListener("dragleave", () => {
        input.classList.remove("is-dragover");
      });

      input.addEventListener("drop", async (ev) => {
        ev.preventDefault();
        input.classList.remove("is-dragover");
        await this.#handleDocumentDrop(ev, input);
      });
    }

    // Support clicking inline roll results inside the thread
    root.querySelectorAll("a.inline-roll").forEach((anchor) => {
      anchor.addEventListener("click", (ev) => {
        ev.preventDefault();
        anchor.classList.toggle("expanded");
      });
    });
  }

  async #handleSend() {
    const input = this.element?.querySelector(".gmw-input");
    if (!input || !this.activeThreadId) return;

    const text = input.value;
    if (!text.trim()) return;

    this._draftText = "";
    input.value = "";
    this._shouldAutoScroll = true;

    await WhisperStore.sendMessage(this.activeThreadId, text, this.speakerMode);
    input.focus();
  }

  async #handleDocumentDrop(event, textarea) {
    const TextEditorImpl =
      foundry.applications?.ux?.TextEditor?.implementation ?? TextEditor;

    const data = TextEditorImpl.getDragEventData(event);
    if (!data?.uuid) return;

    const doc = await fromUuid(data.uuid);
    const label = doc?.name ?? data.uuid;
    const link = `@UUID[${data.uuid}]{${label}}`;

    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const spacerBefore = before && !before.endsWith(" ") && !before.endsWith("\n") ? " " : "";
    const spacerAfter = after && !after.startsWith(" ") && !after.startsWith("\n") ? " " : "";

    textarea.value = `${before}${spacerBefore}${link}${spacerAfter}${after}`;
    this._draftText = textarea.value;
    textarea.focus();
  }

  async #handleCreateGroup() {
    const players = game.users.filter((u) => !u.isGM);
    if (!players.length) {
      ui.notifications.warn("No players available to add to a group thread.");
      return;
    }

    const checkboxes = players
      .map(
        (p) => `
          <label class="gmw-dialog-check">
            <input type="checkbox" name="playerIds" value="${p.id}" />
            <span>${foundry.utils.escapeHTML(p.name)}</span>
          </label>
        `
      )
      .join("");

    const content = `
      <div class="gmw-dialog-form">
        <div class="form-group">
          <label>Group Title (optional)</label>
          <input type="text" name="title" placeholder="e.g., Scouting Party" />
        </div>
        <div class="form-group">
          <label>Select Players</label>
          <div class="gmw-dialog-checklist">${checkboxes}</div>
        </div>
      </div>
    `;

    const result = await foundry.applications.api.DialogV2.prompt({
      window: { title: "New Private Group Thread" },
      content,
      ok: {
        label: "Create Thread",
        icon: "fa-solid fa-users",
        callback: (_event, button) => {
          const form = button.form;
          const title = form.elements.title?.value ?? "";
          const checked = Array.from(
            form.querySelectorAll('input[name="playerIds"]:checked')
          ).map((cb) => cb.value);
          return { title, playerIds: checked };
        }
      },
      rejectClose: false
    });

    if (!result?.playerIds?.length) return;
    const created = await WhisperStore.createGroupThread(result.playerIds, result.title);
    if (created) {
      this.activeThreadId = created.id;
      this._shouldAutoScroll = true;
      await this.render();
    }
  }

  async #handleClearThread() {
    if (!this.activeThreadId) return;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: "Clear Thread History" },
      content: "<p>Delete all messages in this private thread? This cannot be undone.</p>"
    });
    if (confirmed) {
      await WhisperStore.clearThread(this.activeThreadId);
    }
  }

  async #handleDeleteGroup() {
    if (!this.activeThreadId) return;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: "Delete Group Thread" },
      content: "<p>Permanently delete this group thread and its messages?</p>"
    });
    if (confirmed) {
      await WhisperStore.deleteGroupThread(this.activeThreadId);
      this.activeThreadId = null;
      await this.render();
    }
  }

  #formatTimestamp(ts) {
    const date = new Date(ts);
    const now = new Date();
    const sameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();

    return sameDay
      ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
}