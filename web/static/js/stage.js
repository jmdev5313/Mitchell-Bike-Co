// The demo stage (/demo): a visitor picks a repair story, then plays it. The workshop is at full width,
// and the Customer's phone is in a "Customer POV" overlay that opens from a tab at the bottom. A step guide says whose turn it is; the tab says
// "New" when it's the Customer's turn, and the next button on that side gets a ring (cue.js).
// Demo mode only: it signs in to the workshop and opens the Customer's link for you.

import { h, api, dollars } from "./dom.js";
import { startStory as start } from "./story.js";

const stage = document.getElementById("stage");
const guide = document.getElementById("guide");
const stepsList = document.getElementById("steps");
const restart = document.getElementById("restart");
const frameMechanic = document.getElementById("frame-mechanic");
const workshop = document.getElementById("side-mechanic");
const pov = document.getElementById("pov");
const povTab = document.getElementById("pov-tab");
const povSub = document.getElementById("pov-sub");
const povBadge = document.getElementById("pov-badge");
const sheet = document.getElementById("pov-sheet");
const scrim = document.getElementById("pov-scrim");
const phone = document.getElementById("phone");
const screen = document.getElementById("phone-screen");
const phoneApp = document.getElementById("phone-app");  // the page under the phone's status bar
const allBikes = document.getElementById("all-bikes");

const PHONE_W = 390;
const PHONE_H = 844;

let frameCustomer = null;
let last = { step: null, whose: null, token: undefined };
let collapseTimer = null;
let stories = [];
let current = null;  // the story being played, from sessionStorage
let recording = null;  // a recorded run being played (GET /api/demo's `recorded`), or null

function storedStory() {
  try { return sessionStorage.getItem("mbc-story"); } catch { return null; }
}

const stepNames = (first) => ["Ask the Agent", "Send the quote", `${first} approves`, "The repair", `${first} pays`];

async function boot() {
  let info;
  try {
    info = await api("/api/demo");
  } catch {
    guide.textContent = "Couldn't reach the shop's API. Is make api running?";
    return;
  }
  if (!info.demo_mode) {
    for (const el of [stepsList, restart]) el.hidden = true;
    guide.hidden = true;
    stage.replaceChildren(h("div", { class: "page" },
      h("h1", { class: "display" }, "The demo stage needs demo mode"),
      h("p", { class: "lede", style: "max-width: 640px" },
        "Set DEMO_MODE=1 in .env and restart make api. Demo mode signs you in to the workshop and opens the Customer's link for you, so only use it with synthetic data."),
      h("p", {}, h("a", { href: "/" }, "Back to the front door"))));
    return;
  }
  if (info.staff_passcode) {
    try { sessionStorage.setItem("mbc-staff-passcode", info.staff_passcode); } catch { /* private mode */ }
  }
  const story = info.story;
  recording = info.recorded || null;
  try { stories = await api("/api/demo/stories"); } catch { stories = []; }
  current = stories.find((s) => s.key === storedStory()) || null;
  let fresh = false;  // the front door just started a story: open a new conversation with its message
  try { fresh = sessionStorage.getItem("mbc-story-fresh") === "1"; sessionStorage.removeItem("mbc-story-fresh"); } catch { /* private mode */ }
  frameMechanic.src = fresh ? `/workshop?fresh=${Date.now()}#/agent`
    : story.work_order_id ? `/workshop#/work-orders/${story.work_order_id}` : "/workshop#/work-orders";
  frameMechanic.addEventListener("load", () => cue(last.story));
  render(story);
  setInterval(tick, 2000);
  addEventListener("resize", fitPhone);
  povTab.addEventListener("click", () => setOpen(sheet.hidden));
  scrim.addEventListener("click", () => setOpen(false));
  addEventListener("keydown", (event) => { if (event.key === "Escape" && !sheet.hidden) setOpen(false); });
  allBikes.addEventListener("click", () => { location.href = "/"; });
  const chosen = new URLSearchParams(location.search).get("story");
  const pick = stories.find((s) => s.key === chosen);
  if (pick) {
    history.replaceState(null, "", "/demo");  // a reload continues the story instead of restarting it
    try {
      await startStory(pick);
    } catch (e) {
      guide.textContent = `Couldn't start this story: ${e.message}`;  // e.g. the hosted demo's limit on new shops
    }
  } else if (!current && !fresh) {
    location.replace("/#choose-title");  // the stories are chosen on the starting screen
  } else {
    allBikes.hidden = false;
  }
}

async function tick() {
  if (document.hidden) return;
  try {
    const info = await api("/api/demo");
    recording = info.recorded || null;
    render(info.story);
  } catch { /* the next tick will try again */ }
}

function render(story) {
  const first = (story.customer || current?.customer || "Emma Clark").split(" ")[0];
  const names = stepNames(first);
  const playNext = Boolean(recording && recording.next_message && story.whose === "mechanic");
  const changed = story.step !== last.step || story.whose !== last.whose || playNext !== last.playNext;

  // The steps across the top
  stepsList.replaceChildren(...names.map((name, i) => {
    const n = i + 1;
    const state = n < story.step ? "done" : n === story.step ? "current" : "todo";
    return h("li", { class: state, "aria-current": state === "current" ? "step" : null },
      h("span", { class: "n", "aria-hidden": "true" }, String(n)), name,
      state === "done" ? h("span", { class: "visually-hidden" }, " (done)") : null);
  }));

  // Whose turn
  const theirs = story.whose === "customer";
  workshop.classList.toggle("is-turn", story.whose === "mechanic");
  pov.classList.toggle("is-turn", theirs);
  povBadge.hidden = !theirs;
  povSub.textContent = theirs ? `Your turn as ${first}` : `${first}'s phone`;
  // Guide and steps first, so the screen reader hears the step, then the change.
  if (changed || story.next_step !== last.story?.next_step || story.answered !== last.story?.answered) {
    guide.replaceChildren(...guideText(story, first));
  }

  // The Customer's phone: her link appears once the shop has sent her something
  if (story.customer_token !== last.token) {
    if (story.customer_token) {
      frameCustomer = h("iframe", { title: `${first}'s page, on her phone`, src: `/c/${story.customer_token}` });
      frameCustomer.addEventListener("load", () => cue(last.story));
      phoneApp.replaceChildren(frameCustomer);
    } else {
      frameCustomer = null;
      phoneApp.replaceChildren(h("div", { class: "phone-empty" },
        h("p", { class: "display" }, "No messages yet"),
        h("p", {}, `${first} gets a private link when the Mechanic sends her the quote. It opens here.`)));
    }
    fitPhone();
  } else if (changed && frameCustomer && (theirs || story.step === 6)) {
    frameCustomer.contentWindow.location.reload();  // her page doesn't refresh itself
  }

  // When her turn ends, give her page a moment to show what happened, then fold it away.
  if (changed && last.whose === "customer" && story.whose === "mechanic" && !sheet.hidden) {
    clearTimeout(collapseTimer);
    collapseTimer = setTimeout(() => setOpen(false), 1800);
  }

  last = { step: story.step, whose: story.whose, token: story.customer_token, story, playNext };
  cue(story);
}

/** Whose turn, and one short line. The rings show which button; the steps up top show where you are. */
function guideText(story, first) {
  const total = story.total_cents !== null ? dollars(story.total_cents) : "the quote";
  if (recording && recording.next_message && story.whose === "mechanic" && story.action !== "reply") {
    return [h("span", { class: "lead whose-recorded" }, "Recorded run"), h("span", {}, story.step === 1
      ? "Press Play in the workshop to watch the Agent's recorded turn. It plays at the speed it ran, about 30 seconds."
      : `Press Play: the Agent drafts ${first}'s message, as recorded.`)];
  }
  const tag = story.whose === "customer" ? `Your turn · ${first}` : story.whose === "mechanic" ? "Your turn · Mechanic" : "Done";
  const say = (...parts) => [h("span", { class: `lead whose-${story.whose}` }, tag), h("span", {}, ...parts)];
  switch (story.step) {
    case 1:
      if (!story.work_order_id && story.answered) {  // the Agent answered without opening a work order
        if (recording) {
          return [h("span", { class: "lead whose-nobody" }, "Done"), h("span", {},
            "The Agent answered without opening a work order, so there's nothing to quote: that's the end of this recorded story. Start over, or pick another bike.")];
        }
        return say("The Agent answered without opening a work order. Read its reply: answer it in the workshop if it asked you something, or that's the story. Start over, or pick another bike.");
      }
      return story.work_order_id
        ? say("The Agent is working. Watch its tool calls; its draft to ", first, " appears in the chat.")
        : say(current ? `Press Send in the workshop: ${first}'s story is in the box. A turn takes 20 to 40 seconds.`
          : "Start with the Agent, then Send. A turn takes 20 to 40 seconds.");
    case 2:
      return say(`Send the Agent's quote to ${first}.`);
    case 3:
      return story.whose === "mechanic"
        ? say(first, " wrote to the shop: answer her from the Messages tab, then it's her turn to approve.")
        : say(`Open Customer POV and approve ${total}. Optional: press Tab to ask a question first.`);
    case 4:
      return say(/[.!?]$/.test(story.next_step) ? story.next_step : `${story.next_step}.`);  // "…from Velo Supply Co." already ends in one
    case 5:
      return story.whose === "mechanic"
        ? say(first, " wrote to the shop: answer her from the Messages tab. She can pay any time.")
        : say(`Open Customer POV and pay ${total} with Stripe's test card: no real money moves.`);
    default:
      return story.status === "declined"
        ? say(first, " declined the quote. Start over to run it again.")
        : say("That's the whole story. See who did what in the work order's History tab, or Start over.");
  }
}

/** Tell each side which controls to ring: only the side whose turn it is gets any. */
function cue(story) {
  if (!story) return;
  const id = story.work_order_id;
  const row = id ? [`.data tr:has(a[href="#/work-orders/${id}"])`] : [];  // on the list, the job's row
  const draft = [".draft-card.is-draft .review", ".draft-band .btn-send"];
  let mechanic = [];
  if (story.answered && !id) {
    mechanic = [];  // the Agent answered without a work order: nothing to point at
  } else if (story.whose === "mechanic" && recording && recording.next_message && story.action !== "reply") {
    mechanic = [".job-chat .composer button[type=submit]", '.job[data-view="work"] .job-switch button:first-child'];  // Play
  } else if (story.whose === "mechanic") {
    if (story.step === 1) mechanic = id ? [] : [".start-agent", ".job-chat .composer button[type=submit]"];
    else mechanic = [...(story.action === "send_draft" ? draft : [".nextbar .do .btn", recording ? ".reply-band .btn-write" : ".reply-band .btn-ask"]), ...row,
      // When the next button is on a tab that isn't showing, ring the tab.
      story.action === "reply" ? '#tab-messages[aria-selected="false"]' : story.action && story.action !== "send_draft" ? '#tab-overview[aria-selected="false"]' : null,
      '.job[data-view="chat"] .job-switch button:last-child'];  // the next button is on the work order half
  }
  const customer = story.whose === "customer" ? [".btn-big"] : [];
  povTab.classList.toggle("cue", story.whose === "customer" && sheet.hidden);
  post(frameMechanic, mechanic);
  if (frameCustomer) post(frameCustomer, customer);
}

function post(frame, selectors) {
  try { frame.contentWindow.postMessage({ type: "mbc-cue", selectors }, location.origin); } catch { /* not loaded yet */ }
}

/** Open or fold away the Customer POV overlay. */
function setOpen(open) {
  clearTimeout(collapseTimer);
  sheet.hidden = !open;
  scrim.hidden = !open;
  pov.classList.toggle("is-open", open);
  povTab.setAttribute("aria-expanded", String(open));
  povTab.querySelector(".pov-caret").textContent = open ? "▼" : "▲";
  povTab.classList.toggle("cue", !open && last.whose === "customer");
  if (open) fitPhone();
}

/** Scale the phone to fit the overlay, keeping a real phone's proportions. */
function fitPhone() {
  if (sheet.hidden) return;
  const room = { w: Math.min(innerWidth - 64, 460), h: stage.clientHeight - 24 };  // the tab sits in the bottom bar, below
  const bezel = 2 * 12;  // the phone's frame, in CSS (.phone border)
  const scale = Math.max(0.4, Math.min(1, room.w / (PHONE_W + bezel), (room.h - 16) / (PHONE_H + bezel)));
  phone.style.width = `${Math.round(PHONE_W * scale) + bezel}px`;
  phone.style.height = `${Math.round(PHONE_H * scale) + bezel}px`;
  screen.style.width = `${PHONE_W}px`;
  screen.style.height = `${PHONE_H}px`;
  screen.style.transform = `scale(${scale})`;
}

restart.addEventListener("click", async () => {
  restart.disabled = true;
  guide.replaceChildren(h("span", { class: "lead" }, "Starting over…"));
  try {
    if (current) await startStory(current);  // replay the story being played
    else {
      await api("/api/demo/reset", { method: "POST" });
      frameMechanic.src = `/workshop?fresh=${Date.now()}#/work-orders`;  // a new load, even if the address was the same
      setOpen(false);
      last = { step: null, whose: null, token: undefined };
      await tick();
    }
  } catch (e) {
    guide.textContent = `Couldn't start over: ${e.message}`;
  } finally {
    restart.disabled = false;
  }
});

// --- Starting a story (chosen on the starting screen) ---------------------------------

async function startStory(s) {
  await start(s.key, { recorded: Boolean(recording) });  // starting over keeps a recorded run recorded
  try { sessionStorage.removeItem("mbc-story-fresh"); } catch { /* private mode */ }
  current = s;
  allBikes.hidden = false;
  setOpen(false);
  frameMechanic.src = `/workshop?fresh=${Date.now()}#/agent`;  // a new conversation with the story's message ready
  last = { step: null, whose: null, token: undefined };
  await tick();
}

boot();
