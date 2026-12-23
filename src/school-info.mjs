import path from "node:path";
import { addDays, isoDateInTimeZone } from "./date-range.mjs";
import { normalizeExamEvents } from "./exam-events.mjs";
import { normalizeScheduleEvents } from "./schedule-events.mjs";
import { normalizeSchoolEvents } from "./school-events.mjs";
import { SchulmanagerApi } from "./schulmanager-api.mjs";
import { TokenStore } from "./token-store.mjs";

const LETTERS_PER_PAGE = 15;
const MAX_LETTER_PAGES = 40;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

// An error whose message is safe and useful to show to the caller.
export class SchoolInfoError extends Error {}

// Read-only access to school data for agents. Everything is fetched live and
// returned in a reduced form; nothing here is written to disk.
export class SchoolInfo {
  #session = null;

  constructor({
    dataDir = process.env.DATA_DIR || "/data",
    timezone = process.env.SCHULMANAGER_TIMEZONE || "Europe/Berlin",
    createApi = (bundleVersion) => createStoredTokenApi(dataDir, bundleVersion),
    now = () => new Date()
  } = {}) {
    this.timezone = timezone;
    this.createApi = createApi;
    this.now = now;
  }

  async getOverview() {
    const { api } = await this.#open();
    const [newMessages, unreadLetters, subscriptions] = await Promise.all([
      api.callEndpoint("messenger", "count-new-messages"),
      api.callEndpoint("letters", "get-unread-letters-for-widget"),
      this.#subscriptions(api)
    ]);
    return {
      unreadMessages: Number(newMessages) || 0,
      unreadConversations: subscriptions
        .filter((entry) => entry.unreadCount > 0)
        .map(toConversation),
      unreadLetters: (unreadLetters || []).map(({ id, title }) => ({ id, title }))
    };
  }

  async listLetters({ limit = 15, unreadOnly = false } = {}) {
    const { api } = await this.#open();
    const letters = [];
    for await (const letter of iterateLetters(api)) {
      if (!unreadOnly || letter.unread) {
        letters.push(letter);
      }
      if (letters.length === limit) {
        break;
      }
    }
    return { letters };
  }

  async readLetter({ letterId, allowMarkAsRead = false }) {
    const { api } = await this.#open();
    const { meta, letter } = await this.#fetchLetter(api, letterId, allowMarkAsRead);
    return {
      ...meta,
      text: htmlToText(letter.text),
      answerDeadline: letter.answerDeadline || null,
      questions: (letter.questions || []).map((question) => ({
        text: htmlToText(question.text),
        required: Boolean(question.required),
        options: Object.values(question.additionalData?.options || {})
      })),
      attachments: toAttachments(letter.attachments)
    };
  }

  async listConversations({ limit = 20, unreadOnly = false, query = "" } = {}) {
    const { api } = await this.#open();
    const needle = query.trim().toLowerCase();
    const conversations = (await this.#subscriptions(api))
      .map(toConversation)
      .filter((entry) => !unreadOnly || entry.unreadCount > 0)
      .filter(
        (entry) =>
          !needle ||
          [entry.subject, entry.sender, entry.recipients].some((value) =>
            value.toLowerCase().includes(needle)
          )
      )
      .sort((left, right) => right.lastMessageAt.localeCompare(left.lastMessageAt));
    return { total: conversations.length, conversations: conversations.slice(0, limit) };
  }

  async readConversation({ conversationId, limit = 20 }) {
    const { api } = await this.#open();
    const { messages, hasMoreMessages } = await fetchMessages(api, conversationId, limit > 20);
    return {
      conversationId,
      olderMessagesAvailable: hasMoreMessages || messages.length > limit,
      messages: messages.slice(-limit).map((message) => ({
        id: message.id,
        sentAt: message.createdAt,
        sender: fullName(message.sender),
        text: message.text || "",
        attachments: toAttachments(message.attachments)
      }))
    };
  }

  async getAttachmentLink({ source, parentId, attachmentId }) {
    const { api } = await this.#open();
    let attachments;
    if (source === "letter") {
      attachments = (await this.#fetchLetter(api, Number(parentId), false)).letter.attachments;
    } else {
      const { messages } = await fetchMessages(api, parentId, true);
      attachments = messages.flatMap((message) => message.attachments || []);
    }

    const attachment = (attachments || []).find(({ id }) => String(id) === String(attachmentId));
    if (!attachment) {
      throw new SchoolInfoError("Attachment not found.");
    }
    const storageUrl = new URL(await api.callEndpoint(null, "get-remote-storage-url"));
    if (storageUrl.protocol !== "https:") {
      throw new SchoolInfoError("Attachment storage is not served over HTTPS.");
    }
    const encoded = encodeURIComponent(Buffer.from(attachment.file, "utf8").toString("base64"));
    return {
      ...toAttachments([attachment])[0],
      url: `${storageUrl.toString().replace(/\/+$/, "")}/download-file/${encoded}`
    };
  }

  async getHomework({ since, limit = 50 } = {}) {
    const { api, student } = await this.#open();
    const homework = await api.callEndpoint("classbook", "get-homework", {
      student: { id: student.id }
    });
    return {
      homework: (homework || [])
        .filter((entry) => !since || entry.date >= since)
        .sort((left, right) => right.date.localeCompare(left.date))
        .slice(0, limit)
        .map(({ date, subject, homework: text }) => ({ date, subject, text }))
    };
  }

  async getTimetable(range = {}) {
    const { api, student } = await this.#open();
    const { start, end } = this.#range(range, 7);
    const { lessons, classHours } = await api.getSchedule({ start, end, student });
    const events = normalizeScheduleEvents({
      lessons,
      classHours,
      timezone: this.timezone,
      includeCancelled: true,
      mergeAdjacent: true
    });
    return {
      start,
      end,
      lessons: events.map((event) => ({
        date: event.date,
        startTime: event.startTime,
        endTime: event.endTime,
        summary: event.summary,
        subject: event.subjectName,
        teachers: event.teacherNames,
        room: event.location,
        cancelled: Boolean(event.cancelled),
        changed: Boolean(event.changed),
        special: Boolean(event.special),
        description: event.description
      }))
    };
  }

  async getExams(range = {}) {
    const { api, student } = await this.#open();
    const { start, end } = this.#range(range, 180);
    const exams = await api.getExams({ start, end, student });
    return {
      start,
      end,
      exams: normalizeExamEvents({ exams, timezone: this.timezone }).map((exam) => ({
        date: exam.date,
        startTime: exam.startTime,
        endTime: exam.endTime,
        type: exam.examType,
        subject: exam.subjectName,
        description: exam.description
      }))
    };
  }

  async getSchoolEvents(range = {}) {
    const { api } = await this.#open();
    const { start, end } = this.#range(range, 365);
    const events = await api.getSchoolEvents({ start, end });
    return {
      start,
      end,
      events: normalizeSchoolEvents({ events, timezone: this.timezone }).map((event) => ({
        date: event.date,
        endDate: event.endDate,
        startTime: event.startTime || null,
        endTime: event.endTime || null,
        summary: event.summary,
        holiday: event.holiday
      }))
    };
  }

  // Discovering the bundle version and the student is slow, so both are reused
  // between calls. The token is read again every time because a sync may have
  // refreshed it.
  async #open() {
    if (!this.#session || this.#session.expiresAt <= this.now().getTime()) {
      const api = await this.createApi();
      const [bundleVersion, student] = await Promise.all([
        api.getBundleVersion(),
        api.getCurrentStudent()
      ]);
      this.#session = {
        bundleVersion,
        student,
        expiresAt: this.now().getTime() + SESSION_TTL_MS
      };
    }
    const { bundleVersion, student } = this.#session;
    return { api: await this.createApi(bundleVersion), student };
  }

  // Drops the reused session, so the next call discovers it again.
  reset() {
    this.#session = null;
  }

  async #subscriptions(api) {
    return (
      (await api.callEndpoint("messenger", "get-subscriptions", {
        all: true,
        includeArchived: true
      })) || []
    );
  }

  // Opening a letter can set its read receipt, which the school sees. Unread
  // letters are therefore only opened with explicit permission.
  async #fetchLetter(api, letterId, allowMarkAsRead) {
    let meta = null;
    for await (const letter of iterateLetters(api)) {
      if (letter.id === letterId) {
        meta = letter;
        break;
      }
    }
    if (!meta) {
      throw new SchoolInfoError("Letter not found.");
    }
    if (meta.unread && !allowMarkAsRead) {
      throw new SchoolInfoError(
        "This letter is unread. Opening it may mark it as read for the school. Ask the user first, then retry with allow_mark_as_read=true."
      );
    }
    const letter = await api.callEndpoint("letters", "get-letter-for-reading", { letterId });
    return { meta, letter };
  }

  #range({ start, end }, defaultDays) {
    const from = start || isoDateInTimeZone(this.now(), this.timezone);
    const to = end || addDays(from, defaultDays);
    if (to < from) {
      throw new SchoolInfoError("end must not be before start.");
    }
    return { start: from, end: to };
  }
}

async function createStoredTokenApi(dataDir, bundleVersion) {
  const tokenStore = new TokenStore(path.join(dataDir, "token-store.json"));
  return new SchulmanagerApi({
    token: (await tokenStore.readToken()) || process.env.SCHULMANAGER_TOKEN,
    ...(bundleVersion ? { bundleVersion } : {}),
    onNewToken: (token) => tokenStore.writeToken(token)
  });
}

// Each page holds one extra letter that only signals that more exist.
async function* iterateLetters(api) {
  for (let page = 0; page < MAX_LETTER_PAGES; page += 1) {
    const letters =
      (await api.callEndpoint("letters", "get-letters", { offset: page * LETTERS_PER_PAGE })) || [];
    for (const letter of letters.slice(0, LETTERS_PER_PAGE)) {
      yield {
        id: letter.id,
        title: letter.title,
        sentAt: letter.sentDate || letter.createdAt,
        unread: !letter.studentStatuses?.some((status) => status.readTimestamp)
      };
    }
    if (letters.length <= LETTERS_PER_PAGE) {
      return;
    }
  }
}

async function fetchMessages(api, subscriptionId, loadAll) {
  const result = await api.callEndpoint("messenger", "get-messages-by-subscription", {
    subscriptionId,
    loadAll
  });
  return {
    hasMoreMessages: Boolean(result?.hasMoreMessages),
    messages: [...(result?.messages || [])].sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt)
    )
  };
}

function toConversation({ id, unreadCount, isArchived, thread }) {
  return {
    id,
    subject: thread?.subject || "",
    sender: thread?.senderString || "",
    recipients: thread?.recipientString || "",
    lastMessageAt: thread?.lastMessageTimestamp || "",
    unreadCount: unreadCount || 0,
    archived: Boolean(isArchived)
  };
}

// `file` is a JSON array: institution, scope, id, key, type, size, name. The
// key grants access to the file, so only descriptive fields are listed.
function toAttachments(attachments) {
  return (attachments || []).map(({ id, file }) => {
    let fields = [];
    try {
      fields = JSON.parse(file);
    } catch {
      // Keep the entry visible even when its description is unreadable.
    }
    return { id, name: fields[6] ?? null, type: fields[4] ?? null, sizeBytes: fields[5] ?? null };
  });
}

function fullName(person) {
  return [person?.firstname, person?.lastname].filter(Boolean).join(" ");
}

// Named entities for the code points 160 to 255, in order.
const LATIN1_ENTITIES = `
  nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg
  plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34
  iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml
  Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave
  Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil
  egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde
  ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml
`.trim().split(/\s+/);

const HTML_ENTITIES = {
  ...Object.fromEntries(
    LATIN1_ENTITIES.map((name, index) => [name, String.fromCodePoint(160 + index)])
  ),
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ndash: "–", mdash: "—", bull: "•",
  sbquo: "‚", lsquo: "‘", rsquo: "’", bdquo: "„", ldquo: "“", rdquo: "”", hellip: "…", euro: "€"
};

const LINE_BREAK_AFTER = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "ul", "ol"]);
const HIDDEN_CONTENT = new Set(["script", "style"]);

// Builds plain text in a single pass over the markup. The result is not safe
// to insert into HTML: decoded text may contain "<".
export function htmlToText(html) {
  const source = String(html || "");
  let output = "";
  let position = 0;
  let hiddenBy = null;
  let link = null;

  while (position < source.length) {
    const open = source.indexOf("<", position);
    const close = open < 0 ? -1 : source.indexOf(">", open);
    if (close < 0) {
      output += hiddenBy ? "" : decodeEntities(source.slice(position));
      break;
    }
    output += hiddenBy ? "" : decodeEntities(source.slice(position, open));
    if (!/[a-z/!]/i.test(source[open + 1])) {
      output += hiddenBy ? "" : "<";
      position = open + 1;
      continue;
    }

    const tag = source.slice(open + 1, close);
    const isClosing = tag.startsWith("/");
    const name = tag.match(/^\/?([a-z][a-z0-9]*)/i)?.[1].toLowerCase();
    position = close + 1;

    if (hiddenBy) {
      hiddenBy = isClosing && name === hiddenBy ? null : hiddenBy;
    } else if (HIDDEN_CONTENT.has(name)) {
      hiddenBy = isClosing ? null : name;
    } else if (name === "br" || (isClosing && LINE_BREAK_AFTER.has(name))) {
      output += "\n";
    } else if (name === "li" && !isClosing) {
      output += "\n- ";
    } else if (name === "a" && !isClosing) {
      link = { href: linkTarget(tag), start: output.length };
    } else if (name === "a" && link) {
      const label = output.slice(link.start).trim();
      output += link.href && link.href !== label ? ` (${link.href})` : "";
      link = null;
    }
  }

  return output
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function linkTarget(tag) {
  const match = tag.match(/\shref=(?:"([^"]*)"|'([^']*)')/i);
  return decodeEntities(match?.[1] ?? match?.[2] ?? "");
}

function decodeEntities(text) {
  return text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w{1,10});/gi, (match, entity) => {
    if (entity[0] !== "#") {
      return Object.hasOwn(HTML_ENTITIES, entity) ? HTML_ENTITIES[entity] : match;
    }
    const code = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}
