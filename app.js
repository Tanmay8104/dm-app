import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";

import {
  getAuth, onAuthStateChanged, signInWithPopup,
  GoogleAuthProvider, signInWithPhoneNumber,
  RecaptchaVerifier, signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

import {
  getFirestore, doc, getDoc, setDoc, onSnapshot,
  collection, query, where, updateDoc, deleteDoc, serverTimestamp,
  orderBy, limit, writeBatch, arrayUnion, arrayRemove
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.js";
import { cloudinaryConfig } from "./cloudinary-config.js";

const APP = "Dmtify";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const root = document.getElementById("app");

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// ---------------------------------------------------------------
// helpers
// ---------------------------------------------------------------
const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const show = html => { root.innerHTML = html; };
const $ = id => document.getElementById(id);
const initialOf = name => esc((name || "?").trim().charAt(0).toUpperCase() || "?");
const cleanUsername = raw => String(raw || "").trim().toLowerCase().replace(/^@/, "");
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const makeChatId = (a, b) => [a, b].sort().join("__");

// ---------------------------------------------------------------
// state
// ---------------------------------------------------------------
let unsubUser = null;
let unsubProfile = null;
let unsubChats = null;
let unsubReqs = null;
let unsubAdmin = null;
let unsubMessages = null;
let unsubChatDoc = null;

let confirmation = null;
let recaptcha = null;

let currentUser = null;
let userDoc = null;      // users/{uid}   (status, role)
let myProfile = null;    // profiles/{uid} (name, username, status)
let routeKey = "";
let currentView = "login";

let latestChats = [];       // [{ id, participants, type, name, ... }]
let pendingRequests = [];   // incoming friend requests
const people = new Map();   // uid -> { name, username }

function stopChatListeners() {
  if (unsubMessages) unsubMessages();
  if (unsubChatDoc) unsubChatDoc();
  unsubMessages = unsubChatDoc = null;
}

function stopApprovedListeners() {
  if (unsubChats) unsubChats();
  if (unsubReqs) unsubReqs();
  unsubChats = unsubReqs = null;
}

function stopListeners() {
  [unsubUser, unsubProfile, unsubAdmin].forEach(u => u && u());
  unsubUser = unsubProfile = unsubAdmin = null;
  stopApprovedListeners();
  stopChatListeners();
}

async function getPerson(uid) {
  if (people.has(uid)) return people.get(uid);
  let p;
  try {
    const s = await getDoc(doc(db, "profiles", uid));
    const d = s.exists() ? s.data() : {};
    p = { name: d.name || "User", username: d.username || "" };
  } catch {
    p = { name: "User", username: "" };
  }
  people.set(uid, p);
  return p;
}
const nameOf = uid => people.get(uid)?.name || "…";
const usernameOf = uid => people.get(uid)?.username || "";
const ensurePeople = uids =>
  Promise.all([...new Set(uids)].filter(u => !people.has(u)).map(getPerson));

const otherUid = chat => chat.participants.find(u => u !== currentUser.uid);
const isGroup = chat => chat?.type === "group";
const chatTime = c => (c.lastMessageAt?.toMillis?.() ?? c.createdAt?.toMillis?.() ?? 0);

// ---------------------------------------------------------------
// styles
// ---------------------------------------------------------------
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
  .big-av { width:84px;height:84px;font-size:34px;margin:0 auto; }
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
  .sender { display:block;font-size:12px;font-weight:600;color:#aab1ff;margin-bottom:3px; }
  .msg-time { display:block;font-size:10px;opacity:.7;margin-top:5px;text-align:right; }
  .sendbar {
    display:flex;gap:8px;padding:12px;
    border-top:1px solid #292d38;background:#191c25;
  }
  .sendbar input { flex:1;min-width:0; }
  .sendbar button { padding:10px 16px; }
  .empty { color:#9297a5;text-align:center;padding:25px;line-height:1.6; }
  .bar button { white-space:nowrap; }
  .bar .icon, .icon {
    position:relative;background:rgba(255,255,255,.12);
    padding:8px 11px;font-size:17px;line-height:1;
  }
  .badge {
    position:absolute;top:-5px;right:-5px;background:#ff4d4f;color:#fff;
    font-size:11px;min-width:17px;height:17px;border-radius:9px;
    display:flex;align-items:center;justify-content:center;padding:0 4px;
  }
  .badge[hidden] { display:none; }
  .section {
    padding:16px 16px 6px;color:#9297a5;font-size:12px;
    text-transform:uppercase;letter-spacing:.05em;
  }
  .searchbar { display:flex;gap:8px;padding:0 16px 8px; }
  .searchbar input { flex:1;min-width:0; }
  .card {
    margin:8px 16px;padding:12px;background:#1e222d;border-radius:12px;
    display:flex;align-items:center;gap:10px;text-align:left;
  }
  .card .who { flex:1;min-width:0; }
  .form { display:flex;flex-direction:column;gap:10px;padding:16px; }
  .form label { color:#9297a5;font-size:13px;text-align:left; }
  .check-row {
    display:flex;align-items:center;gap:12px;padding:12px 16px;
    border-bottom:1px solid #252934;text-align:left;
  }
  .check-row input { width:auto; }
  .danger { background:#c62828; }
  .attach-btn { background:#2a2f3d; padding:10px 13px; font-size:18px; line-height:1; }
  .bubble img, .bubble video {
    display:block; max-width:100%; max-height:320px;
    border-radius:12px; margin-bottom:6px; background:#0d0f15;
  }
  .bubble img { cursor:pointer; }
  .upload-note { font-size:12px; color:#9297a5; padding:0 14px 6px; background:#191c25; }
  .upload-note[hidden] { display:none; }
  .note { color:#9297a5;font-size:13px;text-align:center;padding:0 16px 16px; }
`;
document.head.appendChild(extraCSS);

// ---------------------------------------------------------------
// media helpers (Cloudinary)
// ---------------------------------------------------------------
const MAX_VIDEO_MB = 25;
const MEDIA_HOST = "https://res.cloudinary.com/";

function mediaHtml(m) {
  if (!m.mediaUrl || typeof m.mediaUrl !== "string" || !m.mediaUrl.startsWith(MEDIA_HOST)) return "";
  const url = esc(m.mediaUrl);
  if (m.mediaType === "video") {
    return `<video src="${url}" controls playsinline preload="metadata"></video>`;
  }
  return `<img src="${url}" loading="lazy" alt="photo" onclick="window.open(this.src, '_blank')">`;
}

// Photo ko chhota karo (max 1280px, JPEG) taaki jaldi upload ho aur data bache
function compressImage(file) {
  return new Promise(resolve => {
    if (file.type === "image/gif") return resolve(file);
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      const max = 1280;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(objectUrl);
      canvas.toBlob(blob => resolve(blob || file), "image/jpeg", 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(objectUrl); resolve(file); };
    img.src = objectUrl;
  });
}

function uploadToCloudinary(file, onProgress) {
  return new Promise((resolve, reject) => {
    const { cloudName, uploadPreset } = cloudinaryConfig;
    if (!cloudName || cloudName.includes("PASTE") || !uploadPreset || uploadPreset.includes("PASTE")) {
      return reject(new Error("cloudinary-config.js me cloudName aur uploadPreset daalo"));
    }
    const form = new FormData();
    form.append("file", file);
    form.append("upload_preset", uploadPreset);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", `https://api.cloudinary.com/v1_1/${cloudName}/auto/upload`);
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let res = {};
      try { res = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && res.secure_url) resolve(res.secure_url);
      else reject(new Error(res.error?.message || "Upload fail hua"));
    };
    xhr.onerror = () => reject(new Error("Internet ya network error"));
    xhr.send(form);
  });
}

// ---------------------------------------------------------------
// login / pending
// ---------------------------------------------------------------
function loginScreen(error = "", otpStage = false) {
  currentView = "login";
  show(`
    <div class="center">
      <div class="big">💬</div>
      <h1>${APP}</h1>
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

  $("google").onclick = async () => {
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (e) {
      loginScreen("Google login error: " + e.code);
    }
  };

  if (otpStage) {
    $("verify").onclick = async () => {
      try {
        await confirmation.confirm($("otp").value.trim());
      } catch (e) {
        loginScreen("OTP verify nahi hua: " + e.code, true);
      }
    };
  } else {
    $("sendotp").onclick = async () => {
      const phone = $("phone").value.trim();
      if (!phone.startsWith("+")) {
        loginScreen("Number country code ke saath likho, jaise +919876543210");
        return;
      }
      try {
        if (!recaptcha) {
          recaptcha = new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
        }
        confirmation = await signInWithPhoneNumber(auth, phone, recaptcha);
        loginScreen("", true);
      } catch (e) {
        if (recaptcha) { recaptcha.clear(); recaptcha = null; }
        loginScreen("OTP error: " + e.code);
      }
    };
  }
}

function pendingScreen(rejected = false) {
  currentView = "pending";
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
  $("logout").onclick = () => signOut(auth);
}

// ---------------------------------------------------------------
// profile setup (naam + unique username)
// ---------------------------------------------------------------
function setupProfileScreen() {
  currentView = "setup";
  show(`
    <div class="center">
      <div class="big">👋</div>
      <h1>Apna profile banao</h1>
      <p>Dost tumhe tumhari <b>ID (username)</b> se dhundh payenge. ID baad me badli nahi ja sakti.</p>
      <input id="setup-name" maxlength="40" placeholder="Tumhara naam" value="${esc(myProfile?.name || "")}">
      <input id="setup-username" maxlength="20" placeholder="username (a-z, 0-9, _)" autocapitalize="none" autocomplete="off">
      <button id="setup-save">Save karo</button>
      <div id="setup-msg" class="err"></div>
      <button class="alt" id="logout">Logout</button>
    </div>
  `);
  $("logout").onclick = () => signOut(auth);

  $("setup-save").onclick = async () => {
    const name = $("setup-name").value.trim();
    const username = cleanUsername($("setup-username").value);
    const msg = $("setup-msg");

    if (!name) { msg.textContent = "Naam likho."; return; }
    if (!USERNAME_RE.test(username)) {
      msg.textContent = "Username 3-20 akshar ka ho: sirf a-z, 0-9 aur _";
      return;
    }

    const btn = $("setup-save");
    btn.disabled = true;
    msg.textContent = "";
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, "usernames", username), { uid: currentUser.uid });
      batch.update(doc(db, "profiles", currentUser.uid), { name, username });
      await batch.commit();
      // profile snapshot aate hi app apne aap home par chala jayega
    } catch (e) {
      msg.textContent = e.code === "permission-denied"
        ? "Ye username shayad pehle se kisi ne le liya hai. Doosra try karo."
        : "Error: " + (e.code || e.message);
      btn.disabled = false;
    }
  };
}

// ---------------------------------------------------------------
// home (chat list)
// ---------------------------------------------------------------
function homeScreen() {
  currentView = "home";
  stopChatListeners();

  show(`
    <div class="bar">
      <h1>${APP}</h1>
      ${userDoc?.role === "admin" ? `<button class="icon" id="btn-admin" title="Join requests">🛡️</button>` : ""}
      <button class="icon" id="btn-friends" title="Dost jodo">➕<span class="badge" id="req-badge" hidden></span></button>
      <button class="icon" id="btn-group" title="Naya group">👥</button>
      <button class="icon" id="btn-profile" title="Profile">👤</button>
    </div>
    <div class="list" id="chat-list"><div class="empty">Loading...</div></div>
  `);

  $("btn-friends").onclick = friendsScreen;
  $("btn-group").onclick = newGroupScreen;
  $("btn-profile").onclick = profileScreen;
  if (userDoc?.role === "admin") $("btn-admin").onclick = openAdmin;

  updateBadge();
  renderChatList();
}

function updateBadge() {
  const badge = $("req-badge");
  if (!badge) return;
  const n = pendingRequests.length;
  badge.hidden = n === 0;
  badge.textContent = n > 9 ? "9+" : String(n);
}

function renderChatList() {
  if (currentView !== "home") return;
  const list = $("chat-list");
  if (!list) return;

  if (!latestChats.length) {
    list.innerHTML = `<div class="empty">Abhi koi chat nahi.<br>➕ se dost ko request bhejo<br>ya 👥 se group banao.</div>`;
    return;
  }

  const items = [...latestChats].sort((a, b) => chatTime(b) - chatTime(a));
  list.innerHTML = items.map(c => {
    const group = isGroup(c);
    const title = group ? c.name : nameOf(otherUid(c));
    const preview = c.lastText || (group ? "Group chat" : "Tap to message");
    return `
      <button class="user-btn chat-item" data-id="${esc(c.id)}">
        <span class="avatar">${group ? "👥" : initialOf(title)}</span>
        <span class="who">
          <b>${esc(title)}</b>
          <span>${esc(preview)}</span>
        </span>
      </button>
    `;
  }).join("");

  list.querySelectorAll(".chat-item").forEach(btn => {
    btn.onclick = () => openChat(btn.dataset.id);
  });
}

function startApprovedListeners() {
  if (unsubChats) return;
  const uid = currentUser.uid;

  unsubChats = onSnapshot(
    query(collection(db, "chats"), where("participants", "array-contains", uid)),
    snap => {
      latestChats = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderChatList();
      const others = latestChats.filter(c => !isGroup(c)).map(otherUid);
      ensurePeople(others).then(renderChatList);
    },
    err => {
      const list = $("chat-list");
      if (list && currentView === "home") {
        list.innerHTML = `<div class="empty err">Chats error: ${esc(err.code)}</div>`;
      }
    }
  );

  unsubReqs = onSnapshot(
    query(
      collection(db, "friendRequests"),
      where("to", "==", uid),
      where("status", "==", "pending")
    ),
    snap => {
      pendingRequests = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      updateBadge();
      if (currentView === "friends") renderIncoming();
    },
    () => {}
  );
}

// ---------------------------------------------------------------
// profile screen
// ---------------------------------------------------------------
function profileScreen() {
  currentView = "profile";
  show(`
    <div class="bar">
      <button id="back">←</button>
      <h1>Profile</h1>
    </div>
    <div class="list">
      <div class="form">
        <div class="avatar big-av">${initialOf(myProfile?.name)}</div>
        <p style="text-align:center">@${esc(myProfile?.username || "")}</p>
        <label for="name-input">Tumhara naam</label>
        <input id="name-input" maxlength="40" value="${esc(myProfile?.name || "")}">
        <button id="save-name">Naam save karo</button>
        <div class="err" id="profile-msg"></div>
        <button class="alt" id="logout">Logout</button>
      </div>
    </div>
  `);

  $("back").onclick = homeScreen;
  $("logout").onclick = () => signOut(auth);

  $("save-name").onclick = async () => {
    const name = $("name-input").value.trim();
    const msg = $("profile-msg");
    if (!name) { msg.textContent = "Naam khali nahi ho sakta."; return; }
    try {
      await updateDoc(doc(db, "profiles", currentUser.uid), { name });
      people.set(currentUser.uid, { name, username: myProfile?.username || "" });
      msg.style.color = "#6bd48a";
      msg.textContent = "Naam save ho gaya ✓";
    } catch (e) {
      msg.style.color = "";
      msg.textContent = "Error: " + (e.code || e.message);
    }
  };
}

// ---------------------------------------------------------------
// friends: search + requests
// ---------------------------------------------------------------
function friendsScreen() {
  currentView = "friends";
  show(`
    <div class="bar">
      <button id="back">←</button>
      <h1>Dost jodo</h1>
    </div>
    <div class="list">
      <div class="section">ID se dhundo</div>
      <form class="searchbar" id="search-form">
        <input id="search-input" placeholder="@username" autocapitalize="none" autocomplete="off">
        <button type="submit">Search</button>
      </form>
      <div id="search-result"></div>
      <div class="section">Aayi hui requests</div>
      <div id="incoming"></div>
    </div>
  `);

  $("back").onclick = homeScreen;
  $("search-form").onsubmit = e => {
    e.preventDefault();
    searchUser($("search-input").value);
  };
  renderIncoming();
}

async function renderIncoming() {
  const box = $("incoming");
  if (!box) return;

  if (!pendingRequests.length) {
    box.innerHTML = `<div class="empty">Koi nayi request nahi.</div>`;
    return;
  }

  await ensurePeople(pendingRequests.map(r => r.from));
  const box2 = $("incoming");
  if (!box2 || currentView !== "friends") return;

  box2.innerHTML = pendingRequests.map(r => `
    <div class="card">
      <span class="avatar">${initialOf(nameOf(r.from))}</span>
      <div class="who">
        <b>${esc(nameOf(r.from))}</b>
        <span>@${esc(usernameOf(r.from))}</span>
      </div>
      <button class="no" data-uid="${esc(r.from)}" data-act="reject">✕</button>
      <button class="ok" data-uid="${esc(r.from)}" data-act="accept">✓</button>
    </div>
  `).join("");

  box2.querySelectorAll("button").forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (btn.dataset.act === "accept") await acceptRequest(btn.dataset.uid);
        else await rejectRequest(btn.dataset.uid);
      } catch (e) {
        alert("Error: " + (e.code || e.message));
        btn.disabled = false;
      }
    };
  });
}

async function acceptRequest(fromUid) {
  const me = currentUser.uid;
  const chatId = makeChatId(me, fromUid);

  const batch = writeBatch(db);
  batch.update(doc(db, "friendRequests", `${fromUid}_${me}`), { status: "accepted" });

  // purani test chat pehle se ho to dobara nahi banani
  const existing = await getDoc(doc(db, "chats", chatId));
  if (!existing.exists()) {
    batch.set(doc(db, "chats", chatId), {
      participants: [me, fromUid].sort(),
      type: "dm",
      createdAt: serverTimestamp()
    });
  }
  await batch.commit();
}

function rejectRequest(fromUid) {
  return updateDoc(doc(db, "friendRequests", `${fromUid}_${currentUser.uid}`), { status: "rejected" });
}

async function searchUser(raw) {
  const box = $("search-result");
  if (!box) return;
  const username = cleanUsername(raw);
  const note = text => { box.innerHTML = `<div class="empty">${esc(text)}</div>`; };

  if (!USERNAME_RE.test(username)) {
    note("Username 3-20 akshar ka hota hai: a-z, 0-9, _");
    return;
  }
  note("Dhundh rahe hain...");

  try {
    const us = await getDoc(doc(db, "usernames", username));
    if (!us.exists()) { note("Is ID ka koi user nahi mila."); return; }

    const uid = us.data().uid;
    const me = currentUser.uid;
    if (uid === me) { note("Ye tumhari apni ID hai 🙂"); return; }

    const person = await getPerson(uid);
    const [chatSnap, outSnap, inSnap] = await Promise.all([
      getDoc(doc(db, "chats", makeChatId(me, uid))),
      getDoc(doc(db, "friendRequests", `${me}_${uid}`)),
      getDoc(doc(db, "friendRequests", `${uid}_${me}`))
    ]);

    let action = "";
    if (chatSnap.exists()) {
      action = `<button data-act="chat">Message</button>`;
    } else if (inSnap.exists() && inSnap.data().status === "pending") {
      action = `<button class="ok" data-act="accept">Accept</button>`;
    } else if (outSnap.exists() && outSnap.data().status === "pending") {
      action = `<button class="alt" data-act="cancel">Request bheji hai · Cancel</button>`;
    } else if (outSnap.exists() && outSnap.data().status === "rejected") {
      action = `<span class="note">Request reject hui</span>`;
    } else {
      action = `<button data-act="send">Request bhejo</button>`;
    }

    box.innerHTML = `
      <div class="card">
        <span class="avatar">${initialOf(person.name)}</span>
        <div class="who">
          <b>${esc(person.name)}</b>
          <span>@${esc(username)}</span>
        </div>
        ${action}
      </div>
    `;

    const btn = box.querySelector("button");
    if (!btn) return;
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const act = btn.dataset.act;
        if (act === "chat") return openChat(makeChatId(me, uid));
        if (act === "accept") await acceptRequest(uid);
        if (act === "cancel") await deleteDoc(doc(db, "friendRequests", `${me}_${uid}`));
        if (act === "send") {
          await setDoc(doc(db, "friendRequests", `${me}_${uid}`), {
            from: me,
            to: uid,
            status: "pending",
            createdAt: serverTimestamp()
          });
        }
        searchUser(username);
      } catch (e) {
        alert("Error: " + (e.code || e.message));
        btn.disabled = false;
      }
    };
  } catch (e) {
    note("Search error: " + (e.code || e.message));
  }
}

// ---------------------------------------------------------------
// groups
// ---------------------------------------------------------------
function friendUids(excluding = []) {
  return [...new Set(
    latestChats.filter(c => !isGroup(c)).map(otherUid)
  )].filter(u => !excluding.includes(u));
}

async function newGroupScreen() {
  currentView = "newgroup";
  const friends = friendUids();
  await ensurePeople(friends);

  show(`
    <div class="bar">
      <button id="back">←</button>
      <h1>Naya group</h1>
    </div>
    <div class="list">
      <div class="form">
        <input id="group-name" maxlength="40" placeholder="Group ka naam">
      </div>
      <div class="section">Dost chuno</div>
      ${friends.length
        ? friends.map(u => `
            <label class="check-row">
              <input type="checkbox" value="${esc(u)}">
              <span class="avatar">${initialOf(nameOf(u))}</span>
              <span class="who"><b>${esc(nameOf(u))}</b><span>@${esc(usernameOf(u))}</span></span>
            </label>`).join("")
        : `<div class="empty">Abhi koi dost nahi hai.<br>Pehle ➕ se dost jodo.</div>`}
      <div class="form">
        <button id="create-group">Group banao</button>
        <div class="err" id="group-msg"></div>
      </div>
    </div>
  `);

  $("back").onclick = homeScreen;
  $("create-group").onclick = async () => {
    const name = $("group-name").value.trim();
    const chosen = [...document.querySelectorAll(".check-row input:checked")].map(i => i.value);
    const msg = $("group-msg");

    if (!name) { msg.textContent = "Group ka naam likho."; return; }
    if (!chosen.length) { msg.textContent = "Kam se kam ek dost chuno."; return; }
    if (chosen.length > 29) { msg.textContent = "Ek group me max 30 members."; return; }

    $("create-group").disabled = true;
    try {
      const ref = doc(collection(db, "chats"));
      await setDoc(ref, {
        participants: [currentUser.uid, ...chosen],
        type: "group",
        name,
        ownerId: currentUser.uid,
        createdAt: serverTimestamp()
      });
      openChat(ref.id);
    } catch (e) {
      msg.textContent = "Error: " + (e.code || e.message);
      $("create-group").disabled = false;
    }
  };
}

async function groupInfoScreen(chat) {
  currentView = "groupinfo";
  stopChatListeners();

  const me = currentUser.uid;
  const isOwner = chat.ownerId === me;
  const addable = isOwner ? friendUids(chat.participants) : [];
  await ensurePeople([...chat.participants, ...addable]);

  show(`
    <div class="bar">
      <button id="back">←</button>
      <h1>Group info</h1>
    </div>
    <div class="list">
      <div class="form">
        <label for="g-name">Group ka naam</label>
        <input id="g-name" maxlength="40" value="${esc(chat.name)}" ${isOwner ? "" : "disabled"}>
        ${isOwner ? `<button id="g-save">Naam save karo</button>` : ""}
        <div class="err" id="g-msg"></div>
      </div>

      <div class="section">Members (${chat.participants.length})</div>
      ${chat.participants.map(u => `
        <div class="row">
          <span class="avatar">${initialOf(nameOf(u))}</span>
          <div class="who">
            <b>${esc(nameOf(u))}${u === chat.ownerId ? " · admin" : ""}${u === me ? " (tum)" : ""}</b>
            <span>@${esc(usernameOf(u))}</span>
          </div>
        </div>`).join("")}

      ${isOwner ? `
        <div class="section">Member jodo</div>
        ${addable.length
          ? addable.map(u => `
              <label class="check-row">
                <input type="checkbox" value="${esc(u)}">
                <span class="avatar">${initialOf(nameOf(u))}</span>
                <span class="who"><b>${esc(nameOf(u))}</b><span>@${esc(usernameOf(u))}</span></span>
              </label>`).join("") +
            `<div class="form"><button id="g-add">Chune hue dost jodo</button></div>`
          : `<div class="empty">Jodne ke liye koi aur dost nahi hai.</div>`}
        <p class="note">Group ka admin group chhod nahi sakta.</p>
      ` : `
        <div class="form"><button class="danger" id="g-leave">Group chhodo</button></div>
      `}
    </div>
  `);

  $("back").onclick = () => openChat(chat.id);
  const msg = $("g-msg");

  if (isOwner) {
    $("g-save").onclick = async () => {
      const name = $("g-name").value.trim();
      if (!name) { msg.textContent = "Naam khali nahi ho sakta."; return; }
      try {
        await updateDoc(doc(db, "chats", chat.id), { name });
        msg.style.color = "#6bd48a";
        msg.textContent = "Naam badal gaya ✓";
      } catch (e) {
        msg.style.color = "";
        msg.textContent = "Error: " + (e.code || e.message);
      }
    };

    const addBtn = $("g-add");
    if (addBtn) {
      addBtn.onclick = async () => {
        const chosen = [...document.querySelectorAll(".check-row input:checked")].map(i => i.value);
        if (!chosen.length) { msg.textContent = "Kisi ko chuno."; return; }
        if (chat.participants.length + chosen.length > 30) {
          msg.textContent = "Ek group me max 30 members.";
          return;
        }
        addBtn.disabled = true;
        try {
          await updateDoc(doc(db, "chats", chat.id), { participants: arrayUnion(...chosen) });
          openChat(chat.id);
        } catch (e) {
          msg.textContent = "Error: " + (e.code || e.message);
          addBtn.disabled = false;
        }
      };
    }
  } else {
    $("g-leave").onclick = async () => {
      if (!confirm("Is group ko chhodna hai?")) return;
      try {
        await updateDoc(doc(db, "chats", chat.id), { participants: arrayRemove(me) });
        homeScreen();
      } catch (e) {
        msg.textContent = "Error: " + (e.code || e.message);
      }
    };
  }
}

// ---------------------------------------------------------------
// chat screen (dm + group)
// ---------------------------------------------------------------
function openChat(chatId) {
  currentView = "chat";
  stopChatListeners();

  const me = currentUser.uid;
  const chatRef = doc(db, "chats", chatId);
  let chat = null;
  let lastDocs = [];

  show(`
    <div class="bar">
      <button id="back">←</button>
      <h1 id="chat-title">…</h1>
      <button class="icon" id="info-btn" hidden>ℹ️</button>
    </div>
    <div class="chat-area" id="messages">
      <div class="empty">Opening chat...</div>
    </div>
    <div class="upload-note" id="upload-note" hidden></div>
    <form class="sendbar" id="send-form">
      <button type="button" class="attach-btn" id="attach-button" aria-label="Photo ya video bhejo">📎</button>
      <input id="file-input" type="file" accept="image/*,video/*" hidden>
      <input id="message-input" maxlength="2000" placeholder="Message..." autocomplete="off">
      <button id="send-button" type="submit">Send</button>
    </form>
  `);

  $("back").onclick = homeScreen;

  const input = $("message-input");
  const sendButton = $("send-button");
  const attachButton = $("attach-button");
  const fileInput = $("file-input");
  const note = $("upload-note");
  const setNote = msg => { note.hidden = !msg; note.textContent = msg || ""; };

  function renderHeader() {
    const title = $("chat-title");
    if (!title || !chat) return;
    title.textContent = isGroup(chat) ? chat.name : nameOf(otherUid(chat));
    const info = $("info-btn");
    info.hidden = !isGroup(chat);
    info.onclick = () => groupInfoScreen(chat);
  }

  function renderMessages() {
    const area = $("messages");
    if (!area) return;

    if (!lastDocs.length) {
      area.innerHTML = `<div class="empty">Say hello! 👋</div>`;
      return;
    }

    const group = isGroup(chat);
    if (group) {
      const missing = lastDocs.map(d => d.data().senderId).filter(u => !people.has(u));
      if (missing.length) ensurePeople(missing).then(renderMessages);
    }

    area.innerHTML = lastDocs.map(d => {
      const m = d.data();
      const mine = m.senderId === me;
      const time = m.createdAt?.toDate
        ? m.createdAt.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : "";
      return `
        <div class="bubble ${mine ? "mine" : "theirs"}">
          ${group && !mine ? `<span class="sender">${esc(nameOf(m.senderId))}</span>` : ""}
          ${mediaHtml(m)}${esc(m.text)}
          <span class="msg-time">${esc(time)}</span>
        </div>
      `;
    }).join("");

    area.scrollTop = area.scrollHeight;
  }

  unsubChatDoc = onSnapshot(chatRef, async snap => {
    if (!snap.exists()) return;
    chat = { id: snap.id, ...snap.data() };
    await ensurePeople(chat.participants);
    renderHeader();
    renderMessages();
  }, err => {
    const area = $("messages");
    if (area && currentView === "chat") {
      area.innerHTML = `<div class="empty err">Chat error: ${esc(err.code)}</div>`;
    }
  });

  unsubMessages = onSnapshot(
    query(collection(db, "chats", chatId, "messages"), orderBy("createdAt", "asc"), limit(100)),
    snap => {
      lastDocs = snap.docs;
      renderMessages();
    },
    err => {
      const area = $("messages");
      if (area && currentView === "chat") {
        area.innerHTML = `<div class="empty err">Messages error: ${esc(err.code)}</div>`;
      }
    }
  );

  // message + chat preview ek saath save karo
  async function saveMessage(data, preview) {
    const batch = writeBatch(db);
    batch.set(doc(collection(db, "chats", chatId, "messages")), {
      senderId: me,
      ...data,
      createdAt: serverTimestamp()
    });
    batch.update(chatRef, {
      lastMessageAt: serverTimestamp(),
      lastText: preview.slice(0, 100)
    });
    await batch.commit();
  }

  $("send-form").onsubmit = async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;

    sendButton.disabled = true;
    try {
      await saveMessage({ text }, text);
      input.value = "";
    } catch (err) {
      alert("Message send error: " + (err.code || err.message));
    } finally {
      sendButton.disabled = false;
      input.focus();
    }
  };

  attachButton.onclick = () => fileInput.click();

  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;

    const isImage = file.type.startsWith("image/");
    const isVideo = file.type.startsWith("video/");
    if (!isImage && !isVideo) {
      alert("Sirf photo ya video bhej sakte ho.");
      return;
    }
    if (isVideo && file.size > MAX_VIDEO_MB * 1024 * 1024) {
      alert(`Video ${MAX_VIDEO_MB} MB se chhota hona chahiye.`);
      return;
    }

    sendButton.disabled = true;
    attachButton.disabled = true;
    const caption = input.value.trim();

    try {
      setNote("Taiyaar kar rahe hain...");
      const toUpload = isImage ? await compressImage(file) : file;
      const url = await uploadToCloudinary(toUpload, p => setNote(`Upload ho raha hai... ${p}%`));

      await saveMessage(
        { text: caption, mediaUrl: url, mediaType: isImage ? "image" : "video" },
        caption || (isImage ? "📷 Photo" : "🎥 Video")
      );
      input.value = "";
      setNote("");
    } catch (err) {
      setNote("");
      alert("Media send error: " + (err.code || err.message));
    } finally {
      sendButton.disabled = false;
      attachButton.disabled = false;
    }
  };
}

// ---------------------------------------------------------------
// admin: join requests
// ---------------------------------------------------------------
function openAdmin() {
  currentView = "admin";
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

  $("back").onclick = () => {
    if (unsubAdmin) unsubAdmin();
    unsubAdmin = null;
    homeScreen();
  };

  const q = query(collection(db, "users"), where("status", "==", "pending"));

  unsubAdmin = onSnapshot(q, snap => {
    const list = $("requests-list");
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
          alert("Update error: " + (e.code || e.message));
          btn.disabled = false;
        }
      };
    });
  }, err => {
    const list = $("requests-list");
    if (list) list.innerHTML = `<div class="empty err">Error: ${esc(err.code)}</div>`;
  });
}

// ---------------------------------------------------------------
// routing (status / profile ke hisaab se screen)
// ---------------------------------------------------------------
function maybeRoute() {
  if (!userDoc || !myProfile) return;

  // Admin ka profile approve karna bhool gaye to apne aap theek kar do
  if (userDoc.role === "admin" && userDoc.status === "approved" && myProfile.status !== "approved") {
    updateDoc(doc(db, "profiles", currentUser.uid), { status: "approved" }).catch(() => {});
  }

  const approved = userDoc.status === "approved" && myProfile.status === "approved";
  const key = [userDoc.status, userDoc.role, myProfile.status, myProfile.username ? "u" : "n"].join("|");
  if (key === routeKey) return;
  routeKey = key;

  stopChatListeners();
  if (unsubAdmin) { unsubAdmin(); unsubAdmin = null; }

  if (userDoc.status === "rejected") { stopApprovedListeners(); return pendingScreen(true); }
  if (!approved) { stopApprovedListeners(); return pendingScreen(false); }
  if (!myProfile.username) { stopApprovedListeners(); return setupProfileScreen(); }

  startApprovedListeners();
  homeScreen();
}

onAuthStateChanged(auth, async user => {
  stopListeners();
  currentUser = user;
  userDoc = null;
  myProfile = null;
  routeKey = "";
  latestChats = [];
  pendingRequests = [];
  people.clear();

  if (!user) {
    loginScreen();
    return;
  }

  show(`<div class="center"><p>Loading...</p></div>`);

  const userRef = doc(db, "users", user.uid);
  const profileRef = doc(db, "profiles", user.uid);

  try {
    const userSnap = await getDoc(userRef);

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

      await setDoc(profileRef, { name, status: "pending" });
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
      userDoc = snap.data();
      maybeRoute();
    }, err => {
      show(`<div class="center"><p class="err">Account error: ${esc(err.code)}</p>
        <button id="logout">Logout</button></div>`);
      $("logout").onclick = () => signOut(auth);
    });

    unsubProfile = onSnapshot(profileRef, snap => {
      if (!snap.exists()) return;
      myProfile = snap.data();
      people.set(user.uid, { name: myProfile.name || "Me", username: myProfile.username || "" });
      maybeRoute();
    }, () => {});

  } catch (e) {
    show(`
      <div class="center">
        <p class="err">Setup error: ${esc(e.code || e.message)}</p>
        <button id="logout">Logout</button>
      </div>
    `);
    $("logout").onclick = () => signOut(auth);
  }
});
