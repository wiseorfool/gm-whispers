import { MODULE_ID, WhisperStore } from "./store.js";
import { WhisperApp } from "./whisper-app.js";

let whisperApp = null;

function getApp() {
  if (!whisperApp) {
    whisperApp = new WhisperApp();
  }
  return whisperApp;
}

function updateUnreadBadges() {
  const totalUnread = WhisperStore.getTotalUnread();

  // Update Scene Control button badge
  const controlBtn = document.querySelector('#scene-controls [data-tool="gm-whispers"]');
  if (controlBtn) {
    if (totalUnread > 0) {
      controlBtn.dataset.unread = String(totalUnread);
    } else {
      delete controlBtn.dataset.unread;
    }
  }

  // Update Players list unread dots
  document.querySelectorAll("#players [data-user-id]").forEach((row) => {
    const userId = row.dataset.userId;
    const unread = WhisperStore.getUnreadForUser(userId);
    row.classList.toggle("gmw-has-unread", unread > 0);
    if (unread > 0) {
      row.dataset.gmwUnread = String(unread);
    } else {
      delete row.dataset.gmwUnread;
    }
  });
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "playSound", {
    name: "Play Notification Sound",
    hint: "Play a subtle sound cue when a new private message arrives.",
    scope: "client",
    config: true,
    type: Boolean,
    default: true
  });

  game.keybindings.register(MODULE_ID, "toggleWindow", {
    name: "Toggle GM Whisper Window",
    hint: "Open or close the private messaging window.",
    editable: [
      {
        key: "KeyW",
        modifiers: [foundry.helpers.interaction.KeyboardManager.MODIFIER_KEYS.ALT]
      }
    ],
    onDown: () => {
      const app = getApp();
      if (app.rendered) {
        app.close();
      } else {
        app.openThread();
      }
      return true;
    }
  });
});

Hooks.once("ready", async () => {
  await WhisperStore.ensureStore();
  updateUnreadBadges();

  // Refresh speaker pill if active token selection changes while window is open
  Hooks.on("controlToken", () => {
    if (whisperApp?.rendered && whisperApp.speakerMode === "character") {
      whisperApp.render();
    }
  });
});

// Add button to left Scene Controls (v13/v14 record structure)
Hooks.on("getSceneControlButtons", (controls) => {
  const tokenTools = controls?.tokens?.tools;
  if (!tokenTools) return;

  tokenTools["gm-whispers"] = {
    name: "gm-whispers",
    title: "GM Whisper (Alt+W)",
    icon: "fa-solid fa-comments",
    order: Object.keys(tokenTools).length,
    button: true,
    visible: true,
    onChange: () => {
      const app = getApp();
      if (app.rendered) {
        app.close();
      } else {
        app.openThread();
      }
    }
  };
});

Hooks.on("renderSceneControls", () => {
  updateUnreadBadges();
});

// Hide the backing JournalEntry from the Journal Directory
Hooks.on("renderJournalDirectory", (_app, html) => {
  const store = WhisperStore.getStoreJournal();
  if (!store) return;
  html.querySelector(`[data-entry-id="${store.id}"]`)?.remove();
});

// Click a player (or GM) in the Players list to open that 1-on-1 DM thread
Hooks.on("renderPlayers", (_app, html) => {
  html.querySelectorAll("[data-user-id]").forEach((row) => {
    const targetId = row.dataset.userId;
    if (!targetId || targetId === game.user.id) return;

    const targetUser = game.users.get(targetId);
    if (!targetUser) return;

    // Players can only DM the GM; GM can DM any player
    const canDM = game.user.isGM ? !targetUser.isGM : targetUser.isGM;
    if (!canDM) return;

    row.classList.add("gmw-dm-clickable");
    row.title = `Private message ${targetUser.name}`;

    row.addEventListener("click", async (ev) => {
      // Allow clicking interactive sub-controls inside the row without hijacking
      if (ev.target.closest("button, a, input")) return;

      const threads = WhisperStore.getVisibleThreads();
      let thread = game.user.isGM
        ? threads.find((t) => t.type === "direct" && t.playerId === targetId)
        : threads.find((t) => t.type === "direct");

      if (!thread && game.user.isGM) {
        const page = await WhisperStore.ensureDirectThread(targetId);
        if (page) thread = { id: page.id };
      }

      if (thread) {
        await getApp().openThread(thread.id);
      }
    });
  });

  updateUnreadBadges();
});

// Provision a 1-on-1 thread if a new player user is created mid-session
Hooks.on("createUser", async (user) => {
  if (game.user.isGM && !user.isGM) {
    await WhisperStore.ensureDirectThread(user.id);
  }
});

// Real-time sync when messages arrive or threads update
Hooks.on("updateJournalEntryPage", async (page, changes) => {
  const store = WhisperStore.getStoreJournal();
  if (!store || page.parent?.id !== store.id) return;

  const updatedMeta = foundry.utils.getProperty(changes, `flags.${MODULE_ID}.thread`);
  const messages = updatedMeta?.messages;
  const latestMsg = Array.isArray(messages) ? messages[messages.length - 1] : null;

  const isIncomingFromOther = latestMsg && latestMsg.senderId !== game.user.id;
  const isViewingThisThread =
    whisperApp?.rendered &&
    whisperApp.activeThreadId === page.id &&
    document.hasFocus();

  if (isIncomingFromOther) {
    if (isViewingThisThread) {
      await WhisperStore.markThreadRead(page.id);
    } else if (game.settings.get(MODULE_ID, "playSound")) {
      foundry.audio.AudioHelper.play(
        { src: "sounds/notify.wav", volume: 0.4, autoplay: true, loop: false },
        false
      );
    }
  }

  if (whisperApp?.rendered) {
    await whisperApp.render();
  }
  updateUnreadBadges();
});

// Refresh badges when read timestamps update
Hooks.on("updateUser", (user, changes) => {
  if (user.id !== game.user.id) return;
  if (foundry.utils.hasProperty(changes, `flags.${MODULE_ID}.lastRead`)) {
    updateUnreadBadges();
  }
});