// One screen per job: the conversation with the Agent on the left, the work order on the right
// (Overview, Bike, History). The panel collapses to a strip; at narrow widths the two become a switch.

import { h, icon, api, dollars, shortDate, longDate } from "./dom.js";

const PANEL = "M2 3h14v12H2zM11 3v12";
import {
  staff, Unauthorized, progressStrip, ledger, draftBand, replyBand, unanswered, customerLink, nextStepBar, historySection,
  takePrefill, takeTab, HERO, startWithAgent, workshopNav,
} from "./staff.js";
import { mechanicTurn, agentTurn, composerForm } from "./agent.js";
import { explainRecordedRuns, longDate as recordedDate } from "./story.js";

// What changes the Overview: the Customer's decision, orders placed or failed, parts in, the repair
// started by the shop, payment. Shown as notices above the quote until the Mechanic clears them or leaves the job.
const OVERVIEW_KINDS = new Set(["approved", "declined", "order_placed", "order_failed", "parts_received", "repair_started", "paid", "refunded"]);
const ACTOR = { agent: "Agent", mechanic: "You", customer: "Customer", shop: "Shop" };

const TABS = [
  {
    id: "overview",
    label: () => [
      "Overview",
      ui.overviewNew ? h("span", { class: "badge tab-badge", "aria-hidden": "true" }, "New") : null,
      ui.overviewNew ? h("span", { class: "visually-hidden" }, ", something changed") : null,
    ],
  },
  {
    id: "messages",
    label: (order) => {
      const sent = order.messages.filter((m) => m.status !== "draft").length;
      const draft = order.messages.some((m) => m.status === "draft");
      // The Customer's messages stay marked until they're answered (a draft in hand counts).
      const fromCustomer = draft ? 0 : unanswered(order).length;
      return [`Messages · ${sent}`,
        // Worded like the other New badges, so it doesn't read as a second count next to the total.
        fromCustomer ? h("span", { class: "badge tab-badge", "aria-hidden": "true" }, fromCustomer > 1 ? `${fromCustomer} new` : "New") : null,
        fromCustomer ? h("span", { class: "visually-hidden" }, `, ${fromCustomer} new from ${order.bike.customer.split(" ")[0]}, waiting for a reply`) : null,
        draft ? h("span", { class: "tab-dot", title: "A draft is waiting" },
          h("span", { class: "visually-hidden" }, ", a draft is waiting")) : null];
    },
  },
  { id: "bike", label: () => "Bike" },
  { id: "history", label: (order) => `History · ${order.history.length}` },
];

// Kept across re-renders (the workshop refreshes in place when something happens).
const ui = { orderId: undefined, tab: "overview", view: "chat", fresh: [], lastEvent: 0, overviewNew: false };

function isCollapsed() {
  try { return localStorage.getItem("mbc-panel") === "collapsed"; } catch { return false; }
}
function setCollapsed(value) {
  try { value ? localStorage.setItem("mbc-panel", "collapsed") : localStorage.removeItem("mbc-panel"); } catch { /* private mode */ }
}

export async function jobScreen(app, { orderId = null, conversationId = null, onUnauthorized }) {
  const order = orderId ? await staff(`/api/work-orders/${orderId}`) : null;
  if (!conversationId && order && order.conversation_ids.length) {
    // Open the newest conversation that has something in it, not an empty one started by mistake.
    const used = order.conversation_ids.length > 1
      ? (await staff("/api/conversations")).filter((c) => c.work_order_id === order.work_order_id && c.turns > 0)
      : [];
    conversationId = used.length ? used[0].id : order.conversation_ids[0];
  }
  const convo = conversationId ? await staff(`/api/conversations/${conversationId}`) : null;
  // A recorded run being played in the hosted demo (null when the live Agent is answering).
  const recording = await api("/api/demo").then((info) => info.recorded || null, () => null);
  if (!order && convo && convo.work_order_id) {
    // The Agent opened a work order in this conversation: it's a job now.
    location.replace(`#/work-orders/${convo.work_order_id}/${convo.conversation_id}`);
    return;
  }

  const id = order ? order.work_order_id : null;
  // A job opens on Messages when the Customer is waiting for an answer, or when a link asked for it.
  const asked = takeTab();
  const firstLook = ui.orderId !== id;
  if (ui.orderId !== id) {
    const reply = order && order.next_step.action && order.next_step.action.kind === "reply";
    // (At narrow widths that also means the work order half, where the message is.)
    Object.assign(ui, { orderId: id, tab: reply || asked === "messages" ? "messages" : "overview", view: reply ? "order" : "chat",
      fresh: [], lastEvent: 0, overviewNew: false });
  } else if (asked === "messages") {
    ui.tab = "messages";
  }
  if (order) noticeChanges(order, firstLook);
  const customer = order ? order.bike.customer : "";
  const first = customer.split(" ")[0];
  document.title = `${order ? `Work order #${id}` : "New job"} · Workshop · Mitchell Bike Co.`;

  let currentConvo = convo ? convo.conversation_id : null;
  const rerender = () => jobScreen(app, { orderId: id, conversationId: currentConvo, onUnauthorized }).catch((e) => {
    if (e instanceof Unauthorized) onUnauthorized();
  });

  // Keep the reader's place when this screen redraws itself.
  const old = app.querySelector(".job");
  const same = old && old.dataset.order === String(id) && old.dataset.convo === String(currentConvo);
  const oldChat = same ? old.querySelector(".transcript") : null;
  const keep = same ? {
    chat: oldChat.scrollTop,
    // Reading the end of the conversation (as after a turn): stay at the end, so the Agent's reply and draft show.
    atEnd: oldChat.scrollHeight - oldChat.scrollTop - oldChat.clientHeight < 120,
    panel: old.querySelector(".job-panel").scrollTop,
  } : null;

  // --- The conversation ---
  const prefill = takePrefill();
  const transcript = h("div", { class: "transcript", "aria-live": "polite" });
  const entries = convo ? convo.entries : [];
  if (entries.length) {
    for (const entry of entries) {
      transcript.append(entry.role === "mechanic" ? mechanicTurn(entry.text, entry.images || [])
        : agentTurn(entry, { order, onReview: reveal, replay: convo.runtime === "recorded" }));
    }
  } else {
    transcript.append(emptyHint({ order, prefill, recording, setText: (text) => composer.api.setText(text), attachPhoto: () => composer.api.attachHeroPhoto() }));
  }

  const composer = composerForm({
    transcript,
    rerender,
    onUnauthorized,
    recording,
    // A job with no conversation yet starts one when the Mechanic first sends.
    conversationId: async () => {
      if (!currentConvo) {
        const { conversation_id } = await staff("/api/conversations", { method: "POST", body: id ? { work_order_id: id } : {} });
        currentConvo = conversation_id;
        history.replaceState(null, "", id ? `#/work-orders/${id}/${conversation_id}` : `#/agent/${conversation_id}`);
      }
      return currentConvo;
    },
  });

  // Only a job with more than one conversation needs a way to pick (and start) them.
  const chatHead = order && order.conversation_ids.length > 1 ? h("div", { class: "job-chat-head" },
    h("span", {}, "Conversations"),
    h("span", { class: "convo-pick" },
      order.conversation_ids.slice().reverse().map((cid, i) => h("a", {
        href: `#/work-orders/${id}/${cid}`, "aria-current": cid === currentConvo ? "true" : null,
        "aria-label": `Conversation ${i + 1}`,
      }, String(i + 1)))),
    h("button", { type: "button", class: "linkish", onclick: () => newConversation().catch(rerender) }, "+ New conversation")) : null;

  async function newConversation() {
    if (!id) return startWithAgent();
    const { conversation_id } = await staff("/api/conversations", { method: "POST", body: { work_order_id: id } });
    location.hash = `#/work-orders/${id}/${conversation_id}`;
  }

  const recordedStrip = recording ? h("div", { class: "recorded-strip", role: "note" },
    h("span", {}, h("strong", {}, "Recorded run"),
      ` · ${recording.model === "claude-sonnet-5-5" ? "Claude Sonnet 5.5" : recording.model}'s real turns on this story, recorded ${recordedDate(recording.recorded_on)}. `
      + "The tool calls run again in your shop; the words are as recorded."),
    h("button", { type: "button", class: "linkish", onclick: () => explainRecordedRuns({ recordedOn: recording.recorded_on }) }, "More")) : null;
  const chat = h("main", { class: "job-chat", id: "job-chat" }, chatHead, recordedStrip, transcript, composer);

  // --- The work order panel ---
  const panel = h("aside", { class: "job-panel rail", id: "job-panel", "aria-label": order ? `Work order #${id}` : "Work order" });

  function drawPanel() {
    if (!order) {
      panel.replaceChildren(h("div", { class: "rail-section" },
        h("h2", { class: "display", style: "font-size: 24px" }, "No work order yet"),
        h("p", { class: "small muted", style: "margin: 0" },
          "When the Agent opens one, this becomes the job's screen: the quote, the draft to the Customer and the next step appear here, beside the conversation.")));
      return;
    }
    if (ui.tab === "overview") ui.overviewNew = false;  // seen: the notices themselves stay until cleared
    const tabs = TABS.map((t) => h("button", {
      type: "button", role: "tab", id: `tab-${t.id}`, "aria-controls": "tabpanel",
      "aria-selected": String(ui.tab === t.id), tabindex: ui.tab === t.id ? "0" : "-1",
      onclick: () => { ui.tab = t.id; drawPanel(); panel.querySelector(`#tab-${t.id}`).focus(); },
    }, t.label(order)));
    const tablist = h("div", { class: "tabs", role: "tablist", "aria-label": "Work order" }, tabs);
    tablist.addEventListener("keydown", (event) => {
      const i = TABS.findIndex((t) => t.id === ui.tab);
      const next = event.key === "ArrowRight" ? i + 1 : event.key === "ArrowLeft" ? i - 1 : null;
      if (next === null) return;
      event.preventDefault();
      ui.tab = TABS[(next + TABS.length) % TABS.length].id;
      drawPanel();
      panel.querySelector(`#tab-${ui.tab}`).focus();
    });
    const body = ui.tab === "bike" ? bikeTab(order)
      : ui.tab === "history" ? h("div", { class: "rail-section" }, historySection(order))
        : ui.tab === "messages" ? messagesTab() : overviewTab();
    panel.replaceChildren(tablist, h("div", { id: "tabpanel", role: "tabpanel", "aria-labelledby": `tab-${ui.tab}` }, body));
  }

  function overviewTab() {
    const diffs = order.bike.differs_from_catalog_model;
    const freshOrders = new Set(ui.fresh.map((e) => e.detail && e.detail.purchase_order_id).filter(Boolean));
    const ordered = new Map();
    for (const po of order.purchase_orders) for (const line of po.lines) ordered.set(line.sku, po);
    const stock = (line) => {
      if (line.kind !== "part") return null;
      const po = ordered.get(line.sku);
      const planned = order.order_plan.lines.find((l) => l.sku === line.sku);
      if (po) {
        return h("span", { class: po.status === "received" ? "stock-in" : "stock-out", style: "display: block" },
          po.status === "received" ? `Arrived from ${po.supplier}` : `Ordered from ${po.supplier}, ${po.lead_time_days} days`,
          freshOrders.has(po.id) ? [" ", h("span", { class: "badge" }, "New")] : null);
      }
      if (line.in_stock) return h("span", { class: "stock-in", style: "display: block" }, "In stock");
      return h("span", { class: "stock-out", style: "display: block" },
        planned ? `Out of stock · planned from ${planned.supplier}, ${planned.lead_time_days} days` : "Out of stock");
    };
    return [
      nextStepBar(order, {
        onChange: rerender,
        onReviewDraft: reveal,
        // "Repair done" goes straight to the Agent for the "ready to pick up" message. (A recorded run
        // sends the same words, from the recording, when the Mechanic presses Play.)
        onFinished: () => recording ? rerender() : composer.api.send(
          `The repair on work order #${id} is done. Draft ${first} a short message that the bike is ready to pick up and can be paid for from the link.`),
        onAskAgent: (prompt) => { showView("chat"); composer.api.setText(prompt); },
        onReply: () => showReply(),
      }),
      diffs.length ? h("div", { class: "mismatch", style: "margin: 16px 24px 0" },
        h("div", { class: "label" }, "Differs from catalog"),
        diffs.map((d) => h("div", {}, `${d.kind.replace(/_/g, " ")}: `, h("s", { class: "muted" }, d.catalog_model), " → ", h("strong", {}, d.this_bike)))) : null,
      order.lines.length ? h("div", { class: "rail-section" },
        h("h2", {}, order.quoted_total_cents !== null ? "Quote" : "Quote (draft)"),
        notices(),
        ledger(order.lines, order.quoted_total_cents ?? order.total_cents, {
          totalLabel: order.quoted_total_cents !== null ? "Total" : "Running total", stock,
        }),
        order.order_plan.promised_ready_on ? h("p", { class: "small", style: "margin: 10px 0 0" },
          h("strong", {}, "Promised to the Customer: "), longDate(order.order_plan.promised_ready_on)) : null,
        quoteStatus()) : notices(),
    ];
  }

  // The newest changes first, each with who made it. "Clear" puts them away; leaving the job does too.
  function notices() {
    if (!ui.fresh.length) return null;
    const box = h("div", { class: "notices", role: "status" },
      h("div", { class: "head" },
        h("span", { class: "title" }, ui.fresh.length > 1 ? `${ui.fresh.length} changes` : "What changed"),
        h("button", { type: "button", class: "linkish", onclick: () => { ui.fresh = []; drawPanel(); } }, "Clear")),
      h("ul", {}, ui.fresh.slice().reverse().map((e) => h("li", { class: e.is_error ? "is-refused" : null },
        h("span", { class: "badge" }, "New"),
        h("span", {}, h("strong", {}, `${ACTOR[e.actor] || ""}: `), e.summary)))));
    return box;
  }

  // Where the quote stands with the Customer, once they've decided, and whether it's paid.
  function quoteStatus() {
    const paid = order.payments.find((p) => p.status === "paid");
    const decided = order.decided_at && (order.status === "declined" ? `Declined by ${first}` : `Approved by ${first}`);
    if (!decided && !paid) return null;
    return h("p", { class: "small quote-status" },
      decided ? h("span", { class: order.status === "declined" ? "declined" : null }, `${decided}, ${shortDate(order.decided_at)}`) : null,
      paid ? [decided ? " · " : null, h("span", { class: "stock-in" }, `Paid ${dollars(paid.amount_cents)}, ${shortDate(paid.paid_at)}`)] : null);
  }

  function messagesTab() {
    const thread = order.messages.filter((m) => m.status !== "draft");
    return [
      draftBand(order, { onChange: rerender, customerName: customer }),
      replyBand(order, { onChange: rerender, customerName: customer, onAskAgent: askAgentToReply, agent: !recording }),
      h("div", { class: "rail-section" },
        h("h2", {}, `Messages with ${first}`),
        thread.length ? h("ol", { class: "mthread" }, thread.map((m) => h("li", {},
          h("div", { class: "who" },
            m.direction === "to_customer" ? `Shop → ${first}` : first,
            h("div", { class: "when", style: "font-weight: 400" }, shortDate(m.sent_at))),
          h("p", { class: "body" }, m.body,
            m.quoted_total_cents !== null ? h("span", { class: "small muted", style: "display: block; margin-top: 4px" }, `Carried the ${dollars(m.quoted_total_cents)} quote`) : null))))
          : h("p", { class: "small muted", style: "margin: 0" }, "Nothing sent yet."),
        h("div", { style: "margin-top: 14px" }, customerLink(order.customer_link_token, customer))),
    ];
  }

  // "Review and send" in the chat, and "Review the draft" in the next step: open the draft in the
  // large editor over the screen, with the Messages tab behind it (where the draft lives once it's closed).
  function reveal() {
    if (root.classList.contains("is-collapsed")) toggle();  // the editor lives in the panel: a hidden panel can't show it
    ui.tab = "messages";
    drawPanel();
    showView("order");
    const band = panel.querySelector(".draft-band");
    if (band) band.openEditor();
  }

  // "Read and reply" in the next step: the Customer's message, and the ways to answer it.
  function showReply() {
    if (root.classList.contains("is-collapsed")) toggle();
    ui.tab = "messages";
    drawPanel();
    showView("order");
    const band = panel.querySelector(".reply-band");
    if (!band) return;
    band.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    band.focus({ preventScroll: true });
  }

  // "Ask the Agent to draft a reply": straight to the Agent, no second Send. In a recorded run the
  // Mechanic's words are the recording's, so it points at Play instead.
  function askAgentToReply(prompt) {
    showView("chat");
    if (recording) return composer.querySelector("button[type=submit]")?.focus();
    composer.api.send(prompt);
  }

  // --- Layout: collapse, and the narrow-width switch ---
  const toggleButton = h("button", { type: "button", class: "btn btn-outline panel-toggle", "aria-controls": "job-panel", onclick: () => toggle() },
    icon(PANEL, 18, 1.6), h("span", { class: "visually-hidden" }, ""));
  const strip = h("button", { type: "button", class: "panel-strip", "aria-controls": "job-panel", onclick: () => toggle() },
    h("span", {}, order ? `Work order #${id}` : "Work order"));
  function toggle() {
    const collapsed = !root.classList.contains("is-collapsed");
    root.classList.toggle("is-collapsed", collapsed);
    setCollapsed(collapsed);
    drawToggle();
  }
  function drawToggle() {
    const collapsed = root.classList.contains("is-collapsed");
    toggleButton.lastChild.textContent = collapsed ? "Show work order" : "Hide work order";
    toggleButton.title = collapsed ? "Show work order" : "Hide work order";
    toggleButton.setAttribute("aria-expanded", String(!collapsed));
    strip.setAttribute("aria-expanded", String(!collapsed));
  }

  const switches = [["chat", "Agent"], ["order", order ? `Work order #${id}` : "Work order"]].map(([view, label]) =>
    h("button", { type: "button", "aria-pressed": String(ui.view === view), onclick: () => showView(view) }, label));
  function showView(view) {
    ui.view = view;
    root.dataset.view = view;
    switches.forEach((b, i) => b.setAttribute("aria-pressed", String(["chat", "order"][i] === view)));
  }

  const head = h("div", { class: "job-head" },
    h("h1", { class: "display" }, order ? `${customer} · Work order #${id}` : "New job"),
    h("div", { class: "job-tools" }, workshopNav("work-orders"), toggleButton),
    // The case flow: where this job is, from diagnosis to paid.
    order ? h("div", { class: "job-flow" }, progressStrip(order.status)) : null);

  // The divider between the conversation and the work order: drag it, or focus it and use the arrow keys.
  const resizer = h("div", {
    class: "job-resizer", role: "separator", tabindex: "0", "aria-orientation": "vertical",
    "aria-controls": "job-panel", "aria-label": "Resize the work order panel",
    title: "Drag to resize. Double-click to reset.",
  });
  const bounds = () => {
    const width = root.querySelector(".job-body").clientWidth;
    return { min: 340, max: Math.max(340, width - 420) };
  };
  function setWidth(px, save = true) {
    const { min, max } = bounds();
    const width = Math.round(Math.min(max, Math.max(min, px)));
    root.style.setProperty("--panel-w", `${width}px`);
    resizer.setAttribute("aria-valuemin", String(min));
    resizer.setAttribute("aria-valuemax", String(max));
    resizer.setAttribute("aria-valuenow", String(width));
    if (save) { try { localStorage.setItem("mbc-panel-width", String(width)); } catch { /* private mode */ } }
  }
  resizer.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    resizer.setPointerCapture(event.pointerId);
    root.classList.add("is-resizing");
    const right = root.querySelector(".job-body").getBoundingClientRect().right;
    const move = (e) => setWidth(right - e.clientX);
    const stop = () => {
      root.classList.remove("is-resizing");
      resizer.removeEventListener("pointermove", move);
      resizer.removeEventListener("pointerup", stop);
      resizer.removeEventListener("pointercancel", stop);
    };
    resizer.addEventListener("pointermove", move);
    resizer.addEventListener("pointerup", stop);
    resizer.addEventListener("pointercancel", stop);
  });
  resizer.addEventListener("keydown", (event) => {
    const now = panel.getBoundingClientRect().width;
    const step = event.shiftKey ? 96 : 24;
    const { min, max } = bounds();
    const to = { ArrowLeft: now + step, ArrowRight: now - step, Home: max, End: min }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setWidth(to);
  });
  resizer.addEventListener("dblclick", () => {
    root.style.removeProperty("--panel-w");
    try { localStorage.removeItem("mbc-panel-width"); } catch { /* private mode */ }
    resizer.setAttribute("aria-valuenow", String(Math.round(panel.getBoundingClientRect().width)));
  });

  const root = h("div", { class: "job", "data-order": String(id), "data-convo": String(currentConvo), "data-view": ui.view },
    head,
    h("div", { class: "job-switch filters", role: "group", "aria-label": "Show" }, switches),
    h("div", { class: "job-body" }, chat, resizer, strip, panel));
  root.classList.toggle("is-collapsed", isCollapsed());
  drawToggle();
  drawPanel();

  app.replaceChildren(root);
  let saved = null;
  try { saved = Number(localStorage.getItem("mbc-panel-width")) || null; } catch { /* private mode */ }
  if (saved) setWidth(saved, false);
  else resizer.setAttribute("aria-valuenow", String(Math.round(panel.getBoundingClientRect().width)));
  if (keep) {
    transcript.scrollTop = keep.atEnd ? transcript.scrollHeight : keep.chat;
    panel.scrollTop = keep.panel;
  } else {
    transcript.scrollTop = transcript.scrollHeight;
  }
  if (recording) {
    if (recording.photo) composer.api.attachHeroPhoto();  // the recorded message was sent with the story's photo
  } else {
    if (prefill) composer.api.setText(prefill);
    if (prefill === HERO) composer.api.attachHeroPhoto();  // the hero story comes with its photo, when the shop has one
    else if (!entries.length && order) composer.api.setText(`About work order #${id} for ${customer}: `);
  }
  if (order && order.unseen.length) staff(`/api/work-orders/${id}/seen`, { method: "POST" }).catch(() => {});
}

function emptyHint({ order, prefill, recording, setText, attachPhoto }) {
  const turn = (...content) => h("div", { class: "turn", "data-hint": "" }, h("div", { class: "speaker" }, ""), h("div", { class: "content" }, ...content));
  if (recording && recording.next_message && !order) {
    return turn(
      h("p", { style: "font-size: 18px" }, "The recorded run is ready. Press Play to watch the Agent's real turn on this story, tool call by tool call."),
      h("p", { class: "muted" }, "It plays at the speed it ran, about 30 seconds."));
  }
  if (prefill && !order) {
    return turn(
      h("p", { style: "font-size: 18px" }, `The ${prefill === HERO ? "hero story" : "story"} is waiting in the box below. Press Send and watch the Agent work, tool call by tool call.`),
      h("p", { class: "muted" }, "Edit it first if you like: describe what you see, what you measured, and whose bike it is."));
  }
  if (order) {
    return turn(
      h("p", { style: "font-size: 18px" }, `No conversation about work order #${order.work_order_id} yet.`),
      h("p", { class: "muted" }, "Ask the Agent anything about this job. It reads the work order, the bike and the messages before it acts."));
  }
  const copied = h("span", { class: "small muted", role: "status" });
  return turn(
    h("p", { class: "muted", style: "margin-bottom: 4px" }, "Try the hero story:"),
    h("p", {}, `“${HERO}”`),
    h("div", { class: "hint-actions" },
      h("button", { type: "button", class: "btn", onclick: () => { setText(HERO); attachPhoto(); } }, "Use this message"),
      h("button", { type: "button", class: "btn btn-outline", onclick: async () => {
        try { await navigator.clipboard.writeText(HERO); copied.textContent = "Copied"; } catch { copied.textContent = "Select the text above to copy it"; }
      } }, "Copy"),
      copied));
}

function bikeTab(order) {
  const differs = new Set(order.bike.differs_from_catalog_model.map((d) => d.kind));
  const catalog = Object.fromEntries(order.bike.differs_from_catalog_model.map((d) => [d.kind, d.catalog_model]));
  return h("div", {},
    h("div", { class: "rail-section" },
      h("h2", {}, `${order.bike.model} “${order.bike.nickname}”`),
      differs.size ? h("div", { class: "mismatch", style: "margin-bottom: 12px" },
        h("div", { class: "label" }, "Differs from its catalog model"),
        "Fit is checked against this bike, not the catalog.") : null,
      h("table", { class: "compare" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Standard"), h("th", { scope: "col" }, "This bike"), h("th", { scope: "col" }, "Catalog model"))),
        h("tbody", {}, Object.entries(order.bike.standards).map(([kind, name]) =>
          h("tr", { class: differs.has(kind) ? "differs" : null },
            h("th", { scope: "row", style: "font-weight: 400" }, kind.replace(/_/g, " ")),
            h("td", { class: "this" }, name),
            h("td", {}, differs.has(kind) ? h("s", {}, catalog[kind]) : "same")))))),
    order.diagnosis ? h("div", { class: "rail-section" },
      h("h2", {}, "Diagnosis"), h("p", { style: "margin: 0; white-space: pre-line" }, order.diagnosis)) : null,
    order.bike.service_history.length ? h("div", { class: "rail-section" },
      h("h2", {}, "Service history"),
      h("ol", { class: "small", style: "margin: 0; padding-left: 18px; line-height: 1.6" },
        order.bike.service_history.slice().reverse().map((r) =>
          h("li", {}, `${shortDate(r.date)} ${r.date.slice(0, 4)} · ${r.odometer_km?.toLocaleString("en-US") ?? "?"} km · ${r.summary}`)))) : null);
}

/**
 * Collect the changes that matter on the Overview. On a first look at a job: what others did since the
 * Mechanic last opened it. After that: every new event since this screen last drew, the Mechanic's
 * "parts received" included (the shop starts the repair from it).
 */
function noticeChanges(order, firstLook) {
  const newest = order.history.length ? order.history[order.history.length - 1].id : 0;
  let found;
  if (firstLook) {
    const unseen = new Set(order.unseen.map((e) => e.id));
    found = order.history.filter((e) => unseen.has(e.id) && OVERVIEW_KINDS.has(e.kind));
  } else {
    found = order.history.filter((e) => e.id > ui.lastEvent && OVERVIEW_KINDS.has(e.kind));
  }
  ui.lastEvent = newest;
  if (!found.length) return;
  ui.fresh = [...ui.fresh, ...found];
  if (ui.tab !== "overview") ui.overviewNew = true;
}
