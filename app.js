
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";

import {
  getAuth, onAuthStateChanged, signInWithPopup,
  GoogleAuthProvider, signInWithPhoneNumber,
  RecaptchaVerifier, signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

import {
  getFirestore, doc, getDoc, setDoc, onSnapshot,
  collection, query, where, updateDoc, serverTimestamp,
  addDoc, orderBy, limit
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const root = document.getElementById("app");

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c])
);

const show = html => { root.innerHTML = html; };

let unsubUser = null;
let unsubAdmin = null;
let unsubProfiles = null;
let unsubMessages = null;
let confirmation = null;
let recaptcha = null;
let currentUser = null;
let currentProfile = null;
let showAdmin = false;

const extraCSS = document.createElement("style");
extraCSS.textContent = `
  .user-btn {
    width:100%; display:flex; align-items:center; gap:12px;
    background:transparent; color:white; text-align:left;
    border-radius:0; border-bottom:1px solid #252934;
  }
  .avatar {
    width:44px;height:44px;border-radius:50%;
    background:#343b70;display:flex;align-items:center;
    justify-content:center;font-size:19px;flex-shrink:0;
  }
  .chat-area {
    flex:1;overflow-y:auto;padding:16px;
    display:flex;flex-direction:column;gap:10px;
  }
  .bubble {
    max-width:82%;padding:11px 14px;border-radius:16px;
    overflow-wrap:anywhere;white-space:pre-wrap;
  }
  .mine { align-self:flex-end;background:#5865f2;color:white;border-bottom-right-radius:4px; }
  .theirs { align-self:flex-start;background:#252a35;color:white;border-bottom-left-radius:4px; }
  .msg-time { display:block;font-size:10px;opacity:.7;margin-top:5px;text-align:right; }
  .sendbar {
    display:flex;gap:8px;padding:12px;
    border-top:1px solid #292d38;background:#191c25;
  }
  .sendbar input { flex:1;min-width:0; }
  .sendbar button { padding:10px 16px; }
  .empty { color:#9297a5;text-align:center;padding:25px; }
  .bar button { white-space:nowrap; }
`;
document.head.appendChild(extraCSS);

function stopListeners() {
  if (unsubUser) unsubUser();
  if (unsubAdmin) unsubAdmin();
  if (unsubProfiles) unsubProfiles();
  if (unsubMessages) unsubMessages();
  unsubUser = unsubAdmin = unsubProfiles = unsubMessages = null;
}

function loginScreen(error = "", otpStage = false) {
  show(`
    <div class="center">
      <div class="big">🔒</div>
      <h1>DM App</h1>
      <p>Login karo. Admin approval ke baad hi access milega.</p>
      <button id="google">Continue with Google</button>
      <p>OR</p>
      ${otpStage
        ? `<input id="otp" type="tel" inputmode="numeric" placeholder="Enter OTP">
           <button id="verify">Verify OTP</button>`
        : `<input id="phone" type="tel" placeholder="+919876543210">
           <button id="sendotp" class="alt">Send OTP</button>`}
      <div id="login-error" class="err">${esc(error)}</div>
    </div>
  `);

  document.getElementById("google").onclick = async () => {
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (e) {
      loginScreen("Google login error: " + e.code);
    }
  };

  if (otpStage) {
    document.getElementById("verify").onclick = async () => {
      try {
        await confirmation.confirm(document.getElementById("otp").value.trim());
      } catch (e) {
        loginScreen("OTP verify nahi hua: " + e.code, true);
      }
    };
  } else {
    document.getElementById("sendotp").onclick = async () => {
      const phone = document.getElementById("phone").value.trim();

      if (!phone.startsWith("+")) {
        loginScreen("Number country code ke saath likho, jaise +919876543210");
        return;
      }

      try {
        if (!recaptcha) {
          recaptcha = new RecaptchaVerifier(auth, "recaptcha-container", {
            size: "invisible"
          });
        }
        confirmation = await signInWithPhoneNumber(auth, phone, recaptcha);
        loginScreen("", true);
      } catch (e) {
        if (recaptcha) {
          recaptcha.clear();
          recaptcha = null;
        }
        loginScreen("OTP error: " + e.code);
      }
    };
  }
}

function pendingScreen(rejected = false) {
  show(`
    <div class="center">
      <div class="big">${rejected ? "🚫" : "⏳"}</div>
      <h1>${rejected ? "Request rejected" : "Waiting for approval"}</h1>
      <p>${rejected
        ? "Admin ne abhi access approve nahi kiya."
        : "Tumhari request admin ko bhej di gayi hai. Approval milte hi app khul jayega."}</p>
      <button class="alt" id="logout">Logout</button>
    </div>
  `);
  document.getElementById("logout").onclick = () => signOut(auth);
}

function homeScreen() {
  show(`
    <div class="bar">
      <h1>DMs</h1>
      ${currentProfile.role === "admin" ? `<button id="requests">Requests</button>` : ""}
      <button id="logout">Logout</button>
    </div>
    <div class="muted">Your conversations</div>
    <div class="list" id="users-list">
      <div class="empty">Loading users...</div>
    </div>
  `);

  document.getElementById("logout").onclick = () => signOut(auth);

  if (currentProfile.role === "admin") {
    document.getElementById("requests").onclick = openAdmin;
  }

  if (unsubProfiles) unsubProfiles();

  const q = query(
    collection(db, "profiles"),
    where("status", "==", "approved")
  );

  unsubProfiles = onSnapshot(q, snap => {
    const list = document.getElementById("users-list");
    if (!list) return;

    const people = snap.docs.filter(d => d.id !== currentUser.uid);

    if (!people.length) {
      list.innerHTML = `<div class="empty">Abhi koi doosra approved user nahi hai.</div>`;
      return;
    }

    list.innerHTML = people.map(d => {
      const p = d.data();
      const name = p.name || "DM User";
      return `
        <button class="user-btn" data-uid="${esc(d.id)}" data-name="${esc(name)}">
          <span class="avatar">${esc(name.charAt(0).toUpperCase())}</span>
          <span class="who">
            <b>${esc(name)}</b>
            <span>Tap to message</span>
          </span>
        </button>
      `;
    }).join("");

    list.querySelectorAll(".user-btn").forEach(btn => {
      btn.onclick = () => openChat(btn.dataset.uid, btn.dataset.name);
    });
  }, err => {
    const list = document.getElementById("users-list");
    if (list) list.innerHTML = `<div class="empty err">Users error: ${esc(err.code)}</div>`;
  });
}

function openAdmin() {
  showAdmin = true;
  if (unsubAdmin) unsubAdmin();

  show(`
    <div class="bar">
      <button id="back">←</button>
      <h1>Join requests</h1>
    </div>
    <div class="list" id="requests-list">
      <div class="empty">Loading...</div>
    </div>
  `);

  document.getElementById("back").onclick = () => {
    showAdmin = false;
    if (unsubAdmin) unsubAdmin();
    unsubAdmin = null;
    homeScreen();
  };

  const q = query(collection(db, "users"), where("status", "==", "pending"));

  unsubAdmin = onSnapshot(q, snap => {
    const list = document.getElementById("requests-list");
    if (!list) return;

    if (snap.empty) {
      list.innerHTML = `<div class="empty">No pending requests.</div>`;
      return;
    }

    list.innerHTML = snap.docs.map(d => {
      const u = d.data();
      return `
        <div class="row">
          <div class="who">
            <b>${esc(u.name || "No name")}</b>
            <span>${esc(u.email || u.phone || "")}</span>
          </div>
          <button class="no" data-id="${esc(d.id)}" data-status="rejected">✕</button>
          <button class="ok" data-id="${esc(d.id)}" data-status="approved">✓</button>
        </div>
      `;
    }).join("");

    list.querySelectorAll("button").forEach(btn => {
      btn.onclick = async () => {
        btn.disabled = true;
        const uid = btn.dataset.id;
        const status = btn.dataset.status;

        try {
          await updateDoc(doc(db, "users", uid), { status });
          await updateDoc(doc(db, "profiles", uid), { status });
        } catch (e) {
          alert("Update error: " + e.code);
          btn.disabled = false;
        }
      };
    });
  }, err => {
    const list = document.getElementById("requests-list");
    if (list) list.innerHTML = `<div class="empty err">Error: ${esc(err.code)}</div>`;
  });
}

function makeChatId(uid1, uid2) {
  return [uid1, uid2].sort().join("__");
}

async function openChat(otherUid, otherName) {
  showAdmin = false;
  if (unsubMessages) unsubMessages();
  unsubMessages = null;

  const chatId = makeChatId(currentUser.uid, otherUid);
  const chatRef = doc(db, "chats", chatId);

  show(`
    <div class="bar">
      <button id="back">←</button>
      <h1>${esc(otherName)}</h1>
    </div>
    <div class="chat-area" id="messages">
      <div class="empty">Opening chat...</div>
    </div>
    <form class="sendbar" id="send-form">
      <input id="message-input" maxlength="2000" placeholder="Message..." autocomplete="off">
      <button id="send-button" type="submit">Send</button>
    </form>
  `);

  document.getElementById("back").onclick = () => {
    if (unsubMessages) unsubMessages();
    unsubMessages = null;
    homeScreen();
  };

  try {
    const chatSnap = await getDoc(chatRef);

    if (!chatSnap.exists()) {
      await setDoc(chatRef, {
        participants: [currentUser.uid, otherUid].sort(),
        createdAt: serverTimestamp()
      });
    }

    const messagesQuery = query(
      collection(db, "chats", chatId, "messages"),
      orderBy("createdAt", "asc"),
      limit(100)
    );

    unsubMessages = onSnapshot(messagesQuery, snap => {
      const area = document.getElementById("messages");
      if (!area) return;

      if (snap.empty) {
        area.innerHTML = `<div class="empty">Say hello! 👋</div>`;
        return;
      }

      area.innerHTML = snap.docs.map(d => {
        const m = d.data();
        const mine = m.senderId === currentUser.uid;
        const time = m.createdAt?.toDate
          ? m.createdAt.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "";
        return `
          <div class="bubble ${mine ? "mine" : "theirs"}">
            ${esc(m.text)}
            <span class="msg-time">${esc(time)}</span>
          </div>
        `;
      }).join("");

      area.scrollTop = area.scrollHeight;
    }, err => {
      const area = document.getElementById("messages");
      if (area) area.innerHTML = `<div class="empty err">Messages error: ${esc(err.code)}</div>`;
    });

    document.getElementById("send-form").onsubmit = async e => {
      e.preventDefault();
      const input = document.getElementById("message-input");
      const text = input.value.trim();
      if (!text) return;

      const sendButton = document.getElementById("send-button");
      sendButton.disabled = true;

      try {
        await addDoc(collection(db, "chats", chatId, "messages"), {
          senderId: currentUser.uid,
          text,
          createdAt: serverTimestamp()
        });
        input.value = "";
      } catch (e) {
        alert("Message send error: " + e.code);
      } finally {
        sendButton.disabled = false;
        input.focus();
      }
    };

  } catch (e) {
    show(`
      <div class="center">
        <p class="err">Chat open nahi hua: ${esc(e.code || e.message)}</p>
        <button id="back-home">Back</button>
      </div>
    `);
    document.getElementById("back-home").onclick = homeScreen;
  }
}

onAuthStateChanged(auth, async user => {
  stopListeners();
  showAdmin = false;
  currentUser = user;
  currentProfile = null;

  if (!user) {
    loginScreen();
    return;
  }

  const userRef = doc(db, "users", user.uid);
  const profileRef = doc(db, "profiles", user.uid);

  try {
    let userSnap = await getDoc(userRef);

    if (!userSnap.exists()) {
      const name = user.displayName || user.email?.split("@")[0] || "DM User";

      await setDoc(userRef, {
        name,
        email: user.email || "",
        phone: user.phoneNumber || "",
        status: "pending",
        role: "user",
        createdAt: serverTimestamp()
      });

      await setDoc(profileRef, {
        name,
        status: "pending"
      });

    } else {
      const u = userSnap.data();
      const profileSnap = await getDoc(profileRef);

      if (!profileSnap.exists()) {
        await setDoc(profileRef, {
          name: u.name || user.displayName || "DM User",
          status: u.status || "pending"
        });
      }
    }

    unsubUser = onSnapshot(userRef, snap => {
      if (!snap.exists()) return;

      const u = snap.data();
      currentProfile = u;

      if (showAdmin) return;

      if (u.status === "approved") {
        homeScreen();
      } else if (u.status === "rejected") {
        pendingScreen(true);
      } else {
        pendingScreen(false);
      }
    }, err => {
      show(`<div class="center"><p class="err">Account error: ${esc(err.code)}</p>
        <button id="logout">Logout</button></div>`);
      document.getElementById("logout").onclick = () => signOut(auth);
    });

  } catch (e) {
    show(`
      <div class="center">
        <p class="err">Setup error: ${esc(e.code || e.message)}</p>
        <button id="logout">Logout</button>
      </div>
    `);
    document.getElementById("logout").onclick = () => signOut(auth);
  }
});
