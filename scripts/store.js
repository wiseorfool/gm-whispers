export const MODULE_ID = "gm-whispers";
const STORE_FLAG = "isWhisperStore";
const THREAD_FLAG = "thread";
const LAST_READ_FLAG = "lastRead";

export class WhisperStore {
  /**
   * Locate the hidden JournalEntry backing all private threads.
   * @returns {JournalEntry|undefined}
   */
  static getStoreJournal() {
    return game.journal.find((j) => j.getFlag(MODULE_ID, STORE_FLAG) === true);
  }

  /**
   * Ensure the hidden JournalEntry and 1-on-1 player thread pages exist (GM only).
   */
  static async ensureStore() {
    if (!game.user.isGM) return;

    let journal = this.getStoreJournal();
    if (!journal) {
      journal = await JournalEntry.create({
        name: "__GM_WHISPER_STORE__",
        ownership: {
          default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER
        },
        flags: {
          [MODULE_ID]: {
            [STORE_FLAG]: true
          }
        }
      });
    }

    const players = game.users.filter((u) => !u.isGM);
    for (const player of players) {
      await this.ensureDirectThread(player.id);
    }
  }

  /**
   * Ensure a 1-on-1 thread page exists for a specific player.
   * @param {string} playerId
   * @returns {Promise<JournalEntryPage|null>}
   */
  static async ensureDirectThread(playerId) {
    const journal = this.getStoreJournal();
    if (!journal) return null;

    const existing = journal.pages.find((p) => {
      const meta = p.getFlag(MODULE_ID, THREAD_FLAG);
      return meta?.type === "direct" && meta.playerId === playerId;
    });
    if (existing) return existing;
    if (!game.user.isGM) return null;

    const player = game.users.get(playerId);
    if (!player) return null;

    const ownership = {
      default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE,
      [game.user.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER,
      [player.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER
    };

    const [created] = await journal.createEmbeddedDocuments("JournalEntryPage", [
      {
        name: `DM: ${player.name}`,
        type: "text",
        text: { content: "" },
        ownership,
        flags: {
          [MODULE_ID]: {
            [THREAD_FLAG]: {
              type: "direct",
              playerId: player.id,
              memberIds: [game.user.id, player.id],
              messages: []
            }
          }
        }
      }
    ]);

    return created ?? null;
  }

  /**
   * Create a GM-to-selected-players group thread.
   * @param {string[]} playerIds
   * @param {string} [customTitle]
   * @returns {Promise<JournalEntryPage|null>}
   */
  static async createGroupThread(playerIds, customTitle = "") {
    if (!game.user.isGM) return null;
    const journal = this.getStoreJournal();
    if (!journal) return null;

    const validPlayers = playerIds
      .map((id) => game.users.get(id))
      .filter((u) => u && !u.isGM);

    if (!validPlayers.length) return null;

    const title =
      customTitle.trim() || validPlayers.map((u) => u.name).join(", ");

    const ownership = {
      default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE,
      [game.user.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER
    };
    for (const p of validPlayers) {
      ownership[p.id] = CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
    }

    const [created] = await journal.createEmbeddedDocuments("JournalEntryPage", [
      {
        name: title,
        type: "text",
        text: { content: "" },
        ownership,
        flags: {
          [MODULE_ID]: {
            [THREAD_FLAG]: {
              type: "group",
              title,
              memberIds: [game.user.id, ...validPlayers.map((u) => u.id)],
              messages: []
            }
          }
        }
      }
    ]);

    return created ?? null;
  }

  /**
   * Return all threads visible to the current user, sorted with direct threads first.
   * @returns {Array<{id: string, page: JournalEntryPage, title: string, type: string, playerId?: string, memberIds: string[], messages: object[], unreadCount: number, lastTimestamp: number}>}
   */
  static getVisibleThreads() {
    const journal = this.getStoreJournal();
    if (!journal) return [];

    const lastReadMap = game.user.getFlag(MODULE_ID, LAST_READ_FLAG) ?? {};

    const threads = [];
    for (const page of journal.pages) {
      if (!page.testUserPermission(game.user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER)) {
        continue;
      }

      const meta = page.getFlag(MODULE_ID, THREAD_FLAG);
      if (!meta) continue;

      const messages = Array.isArray(meta.messages) ? meta.messages : [];
      const lastRead = lastReadMap[page.id] ?? 0;

      const unreadCount = messages.filter(
        (m) => m.senderId !== game.user.id && m.timestamp > lastRead
      ).length;

      let title = meta.title || page.name;
      if (meta.type === "direct") {
        if (game.user.isGM) {
          const target = game.users.get(meta.playerId);
          title = target ? target.name : page.name.replace(/^DM:\s*/, "");
        } else {
          const gm = game.users.find((u) => u.isGM);
          title = gm ? `${gm.name} (GM)` : "Game Master";
        }
      }

      const lastTimestamp = messages.length
        ? messages[messages.length - 1].timestamp
        : 0;

      threads.push({
        id: page.id,
        page,
        title,
        type: meta.type,
        playerId: meta.playerId,
        memberIds: meta.memberIds ?? [],
        messages,
        unreadCount,
        lastTimestamp
      });
    }

    return threads.sort((a, b) => {
      if (a.type !== b.type) return a.type === "direct" ? -1 : 1;
      return a.title.localeCompare(b.title);
    });
  }

  /**
   * Total unread count across all visible threads for the current user.
   * @returns {number}
   */
  static getTotalUnread() {
    return this.getVisibleThreads().reduce((sum, t) => sum + t.unreadCount, 0);
  }

  /**
   * Get unread count for a specific user's direct thread (used for Players list badges).
   * @param {string} userId
   * @returns {number}
   */
  static getUnreadForUser(userId) {
    const threads = this.getVisibleThreads();
    if (game.user.isGM) {
      const dm = threads.find((t) => t.type === "direct" && t.playerId === userId);
      return dm?.unreadCount ?? 0;
    }
    const targetUser = game.users.get(userId);
    if (targetUser?.isGM) {
      const dm = threads.find((t) => t.type === "direct");
      return dm?.unreadCount ?? 0;
    }
    return 0;
  }

  /**
   * Mark a thread as read up to the current timestamp for the active user.
   * @param {string} pageId
   */
  static async markThreadRead(pageId) {
    const journal = this.getStoreJournal();
    const page = journal?.pages.get(pageId);
    if (!page) return;

    const meta = page.getFlag(MODULE_ID, THREAD_FLAG);
    const messages = meta?.messages ?? [];
    const latestTs = messages.length
      ? messages[messages.length - 1].timestamp
      : Date.now();

    const currentMap = foundry.utils.duplicate(
      game.user.getFlag(MODULE_ID, LAST_READ_FLAG) ?? {}
    );
    if ((currentMap[pageId] ?? 0) >= latestTs) return;

    currentMap[pageId] = Math.max(Date.now(), latestTs);
    await game.user.setFlag(MODULE_ID, LAST_READ_FLAG, currentMap);
  }

  /**
   * Resolve speaker identity and avatar based on user/character mode.
   * @param {"user"|"character"} mode
   * @returns {{ name: string, img: string, isCharacter: boolean, rollData: object }}
   */
  static resolveSpeaker(mode) {
    if (mode === "character") {
      const controlledActor = canvas.tokens?.controlled?.[0]?.actor;
      const actor =
        (controlledActor?.isOwner ? controlledActor : null) ??
        game.user.character;

      if (actor) {
        return {
          name: actor.name,
          img: actor.img || game.user.avatar || "icons/svg/mystery-man.svg",
          isCharacter: true,
          rollData: actor.getRollData?.() ?? {}
        };
      }
    }

    return {
      name: game.user.isGM ? `${game.user.name} (GM)` : game.user.name,
      img: game.user.avatar || "icons/svg/mystery-man.svg",
      isCharacter: false,
      rollData: game.user.character?.getRollData?.() ?? {}
    };
  }

  /**
   * Append a new message to a thread page, evaluating inline rolls once on send.
   * @param {string} pageId
   * @param {string} rawText
   * @param {"user"|"character"} speakerMode
   */
  static async sendMessage(pageId, rawText, speakerMode = "user") {
    const trimmed = rawText.trim();
    if (!trimmed) return;

    const journal = this.getStoreJournal();
    const page = journal?.pages.get(pageId);
    if (!page) return;

    const speaker = this.resolveSpeaker(speakerMode);
    const escaped = foundry.utils.escapeHTML(trimmed).replace(/\n/g, "<br>");

    const TextEditorImpl =
      foundry.applications?.ux?.TextEditor?.implementation ?? TextEditor;

    // Evaluate inline rolls (e.g. [[1d20+5]]) once at send time so results persist cleanly
    const enrichedHtml = await TextEditorImpl.enrichHTML(escaped, {
      async: true,
      rollData: speaker.rollData
    });

    const meta = foundry.utils.duplicate(page.getFlag(MODULE_ID, THREAD_FLAG) ?? {});
    const messages = Array.isArray(meta.messages) ? meta.messages : [];

    messages.push({
      id: foundry.utils.randomID(),
      senderId: game.user.id,
      senderName: speaker.name,
      senderImg: speaker.img,
      senderColor: game.user.color?.toString() ?? "#888888",
      isCharacter: speaker.isCharacter,
      rawText: trimmed,
      enrichedHtml,
      timestamp: Date.now()
    });

    meta.messages = messages;
    await page.update({
      [`flags.${MODULE_ID}.${THREAD_FLAG}`]: meta
    });

    await this.markThreadRead(pageId);
  }

  /**
   * Clear all messages in a thread (GM only).
   * @param {string} pageId
   */
  static async clearThread(pageId) {
    if (!game.user.isGM) return;
    const journal = this.getStoreJournal();
    const page = journal?.pages.get(pageId);
    if (!page) return;

    const meta = foundry.utils.duplicate(page.getFlag(MODULE_ID, THREAD_FLAG) ?? {});
    meta.messages = [];
    await page.update({
      [`flags.${MODULE_ID}.${THREAD_FLAG}`]: meta
    });
  }

  /**
   * Delete a custom group thread page (GM only).
   * @param {string} pageId
   */
  static async deleteGroupThread(pageId) {
    if (!game.user.isGM) return;
    const journal = this.getStoreJournal();
    const page = journal?.pages.get(pageId);
    if (!page) return;

    const meta = page.getFlag(MODULE_ID, THREAD_FLAG);
    if (meta?.type !== "group") return;
    await page.delete();
  }

  /**
   * Export a thread's message history as a downloadable Markdown file.
   * @param {string} pageId
   */
  static exportThreadMarkdown(pageId) {
    const thread = this.getVisibleThreads().find((t) => t.id === pageId);
    if (!thread) return;

    const lines = [
      `# Private Thread: ${thread.title}`,
      `_Exported ${new Date().toLocaleString()}_`,
      ""
    ];

    for (const msg of thread.messages) {
      const time = new Date(msg.timestamp).toLocaleString();
      const bodyWithRollTotals = this.#extractRollTotals(msg.rawText, msg.enrichedHtml);
      lines.push(`### ${msg.senderName} — ${time}`);
      lines.push(bodyWithRollTotals);
      lines.push("");
    }

    const slug = thread.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const filename = `whisper-${slug || "transcript"}-${Date.now()}.md`;
    saveDataToFile(lines.join("\n"), "text/markdown", filename);
  }

  /**
   * Append resolved inline roll totals next to [[formula]] in Markdown exports.
   * @param {string} rawText
   * @param {string} enrichedHtml
   * @returns {string}
   */
  static #extractRollTotals(rawText, enrichedHtml) {
    if (!enrichedHtml || !rawText.includes("[[")) return rawText;

    const temp = document.createElement("div");
    temp.innerHTML = enrichedHtml;
    const rollAnchors = Array.from(temp.querySelectorAll("a.inline-roll"));
    if (!rollAnchors.length) return rawText;

    let idx = 0;
    return rawText.replace(/\[\[([^\]]+)\]\]/g, (match) => {
      const anchor = rollAnchors[idx++];
      const total = anchor?.textContent?.trim();
      return total ? `${match} *(rolled: ${total})*` : match;
    });
  }
}