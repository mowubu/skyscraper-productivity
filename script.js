/* تهيئة البيانات والتخزين */
(() => {
  "use strict";

  const STORAGE_KEY = "haven-data";
  const BACKUP_KEY = "haven-data-backup";
  const VERSION = 1;
  const MOODS = {
    veryHappy: { label: "Very happy", emoji: "😍" },
    happy: { label: "Happy", emoji: "😊" },
    neutral: { label: "Neutral", emoji: "😐" },
    sad: { label: "Sad", emoji: "😢" },
    angry: { label: "Angry", emoji: "😡" },
    tired: { label: "Tired", emoji: "😴" }
  };
  const WEATHER_TYPES = {
    sunny: "Sunny",
    cloudy: "Cloudy",
    rainy: "Rainy",
    windy: "Windy",
    snowy: "Snowy",
    stormy: "Stormy",
    indoors: "Indoors / not sure"
  };
  const MOOD_PROMPTS = [
    "What had the biggest effect on your mood today?",
    "What is one small thing you appreciated today?",
    "What helped you feel calm, safe, or supported?",
    "What felt difficult, and what might help tomorrow?",
    "What would you like to give yourself credit for today?",
    "What do you need a little more of right now?"
  ];
  const STATUS_CYCLE = [0, 1, 2, 3];
  const TITLES = {
    timer: "Make today count",
    habits: "Build a little consistency",
    mood: "Make space for how you feel",
    pdf: "Make reading feel lighter",
    statistics: "Look at you, showing up"
  };
  const PDF_API_URL_KEY = "haven-pdf-worker-url";
  const PDF_ACCESS_CODE_KEY = "haven-pdf-access-code";
  const PDF_JS_VERSION = "6.5.438";
  const PDF_MAX_BYTES = 15 * 1024 * 1024;
  const PDF_MAX_PAGES = 200;
  const PDF_MAX_TEXT_CHARACTERS = 40000;
  let todayKey = localDateKey(new Date());
  let selectedMoodDate = todayKey;
  let calendarMonth = new Date();
  calendarMonth.setDate(1);
  let habitRange = 90;
  let habitDialogMode = "create";
  let editingHabitId = null;
  let selectedHabitId = null;
  let moodDraftDate = null;
  let moodDraft = null;
  let toastSequence = 0;
  let saveErrorShown = false;
  let lastTimerRenderState = null;
  let lastLiveStatsRefresh = 0;
  let pdfJsPromise = null;
  let pdfWorkerOrigin = "";
  let pdfAccessCode = "";
  let pdfExtractedText = "";
  let pdfLoading = false;
  let pdfSummarizing = false;
  let pdfConnected = false;
  let pdfOperationId = 0;
  let pdfSummaryController = null;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  function localDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function parseDateKey(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
  }

  function dateFromOffset(date, offset) {
    const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    result.setDate(result.getDate() + offset);
    return result;
  }

  function id() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function emptyData() {
    return {
      version: VERSION,
      habits: [],
      sessions: [],
      moods: {},
      theme: "light",
      settings: { focusMinutes: 25, breakMinutes: 5, longBreakMinutes: 15, customMinutes: 45 },
      timer: {
        mode: "pomodoro", running: false, elapsedMs: 0, startedAt: null, phase: "focus",
        sessionId: null, sessionStartedAt: null, subject: "Physics", completedRounds: 0
      }
    };
  }

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.floor(number))) : fallback;
  }

  function sanitizeData(value) {
    if (!isPlainObject(value)) throw new Error("The data file must contain a JSON object.");
    const data = emptyData();
    if (value.version !== VERSION) throw new Error("This data file version is not supported.");
    if (!Array.isArray(value.habits) || !Array.isArray(value.sessions) || !isPlainObject(value.moods) ||
      !isPlainObject(value.settings) || !isPlainObject(value.timer) || !["light", "dark"].includes(value.theme)) {
      throw new Error("The data file is missing required data.");
    }

    const habitIds = new Set();
    const validHabits = value.habits.every((habit) => {
      if (!isPlainObject(habit) || typeof habit.id !== "string" || !habit.id || habitIds.has(habit.id) ||
        typeof habit.name !== "string" || !habit.name.trim() || !parseDateKey(habit.createdAt) ||
        habit.createdAt > todayKey || !isPlainObject(habit.entries)) return false;
      habitIds.add(habit.id);
      return Object.entries(habit.entries).every(([date, status]) =>
        Boolean(parseDateKey(date)) && date >= habit.createdAt && date <= todayKey && [1, 2, 3].includes(status)
      );
    });
    if (!validHabits) throw new Error("The data file contains an invalid habit record.");
    data.habits = value.habits.filter((habit) =>
      isPlainObject(habit) && typeof habit.id === "string" && typeof habit.name === "string" &&
      habit.name.trim() && parseDateKey(habit.createdAt) && habit.createdAt <= todayKey && isPlainObject(habit.entries)
    ).map((habit) => {
      const entries = {};
      Object.entries(habit.entries).forEach(([date, status]) => {
        if (parseDateKey(date) && date >= habit.createdAt && date <= todayKey && [1, 2, 3].includes(status)) entries[date] = status;
      });
      return { id: habit.id.slice(0, 100), name: habit.name.trim().slice(0, 40), createdAt: habit.createdAt, entries };
    });

    const sessionIds = new Set();
    const validSessions = value.sessions.every((session) => {
      if (!isPlainObject(session) || typeof session.id !== "string" || !session.id || sessionIds.has(session.id) ||
        !parseDateKey(session.date) || typeof session.subject !== "string" || !session.subject.trim() ||
        !Number.isFinite(session.durationMs) || session.durationMs <= 0 ||
        (session.startedAt !== undefined && !Number.isFinite(session.startedAt))) return false;
      sessionIds.add(session.id);
      return true;
    });
    if (!validSessions) throw new Error("The data file contains an invalid study session.");
    data.sessions = value.sessions.map((session) => ({
      id: session.id.slice(0, 100),
      date: session.date,
      subject: session.subject.slice(0, 40),
      durationMs: Math.min(session.durationMs, 24 * 60 * 60 * 1000),
      startedAt: Number.isFinite(session.startedAt) ? session.startedAt : Date.now()
    }));

    Object.entries(value.moods).forEach(([date, entry]) => {
      if (!parseDateKey(date) || date > todayKey || !isPlainObject(entry)) {
        throw new Error("The data file contains an invalid mood record.");
      }
      const moodIsValid = entry.mood === null || Object.hasOwn(MOODS, entry.mood);
      const weatherIsValid = entry.weather === undefined || entry.weather === null || Object.hasOwn(WEATHER_TYPES, entry.weather);
      if (!moodIsValid || !weatherIsValid || typeof entry.note !== "string" || entry.note.length > 500 ||
        (entry.mood === null && !entry.note.trim() && !entry.weather)) {
        throw new Error("The data file contains an invalid mood record.");
      }
      data.moods[date] = { mood: entry.mood, note: entry.note, weather: entry.weather || null };
    });
    data.theme = value.theme;
    data.settings = {
      focusMinutes: clampNumber(value.settings.focusMinutes, 1, 180, 25),
      breakMinutes: clampNumber(value.settings.breakMinutes, 1, 60, 5),
      longBreakMinutes: clampNumber(value.settings.longBreakMinutes, 1, 60, 15),
      customMinutes: clampNumber(value.settings.customMinutes, 1, 600, 45)
    };
    const timer = value.timer;
    const completedRounds = Number.isFinite(timer.completedRounds)
      ? clampNumber(timer.completedRounds, 0, 4, 0)
      : timer.phase === "longBreak" ? 4 : timer.phase === "break" ? 1 : 0;
    if (!["pomodoro", "stopwatch", "custom"].includes(timer.mode) ||
      (timer.running !== true && timer.running !== false) || !Number.isFinite(timer.elapsedMs) || timer.elapsedMs < 0 ||
      (timer.startedAt !== null && !Number.isFinite(timer.startedAt)) ||
      (timer.running && !Number.isFinite(timer.startedAt)) ||
      !["focus", "break", "longBreak"].includes(timer.phase) ||
      (timer.mode !== "pomodoro" && timer.phase !== "focus") ||
      (timer.phase === "break" && completedRounds < 1) ||
      (timer.phase === "longBreak" && completedRounds < 4) ||
      (timer.sessionId !== null && typeof timer.sessionId !== "string") ||
      (timer.sessionStartedAt !== null && !Number.isFinite(timer.sessionStartedAt)) ||
      typeof timer.subject !== "string" || timer.subject.length >= 50 ||
      (timer.completedRounds !== undefined && (!Number.isInteger(timer.completedRounds) || timer.completedRounds < 0 || timer.completedRounds > 4))) {
      throw new Error("The data file contains an invalid timer state.");
    }
    data.timer = {
        mode: ["pomodoro", "stopwatch", "custom"].includes(timer.mode) ? timer.mode : "pomodoro",
        running: timer.running === true && Number.isFinite(timer.startedAt),
        elapsedMs: clampNumber(timer.elapsedMs, 0, 24 * 60 * 60 * 1000, 0),
        startedAt: Number.isFinite(timer.startedAt) ? timer.startedAt : null,
        phase: timer.phase,
        sessionId: typeof timer.sessionId === "string" ? timer.sessionId.slice(0, 100) : null,
        sessionStartedAt: Number.isFinite(timer.sessionStartedAt) ? timer.sessionStartedAt : null,
        subject: typeof timer.subject === "string" && timer.subject.length < 50 ? timer.subject : "Physics",
        completedRounds
    };
    return data;
  }

  function loadData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return emptyData();
      return sanitizeData(JSON.parse(raw));
    } catch (error) {
      console.error("Skyscraper could not load saved data:", error);
      showToast("Saved data could not be read. A fresh Skyscraper workspace was opened.", true);
      return emptyData();
    }
  }

  let data = loadData();

  function persist(announceError = true) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      saveErrorShown = false;
      return true;
    } catch (error) {
      console.error("Skyscraper could not save data:", error);
      if (announceError && !saveErrorShown) {
        showToast("Your browser could not save this change. Check available storage space.", true);
        saveErrorShown = true;
      }
      return false;
    }
  }

  function showToast(message, isError = false) {
    const region = $("#toastRegion");
    const toast = document.createElement("div");
    const sequence = ++toastSequence;
    toast.className = `toast${isError ? " error" : ""}`;
    toast.textContent = message;
    toast.dataset.sequence = String(sequence);
    region.append(toast);
    window.setTimeout(() => toast.remove(), 3600);
  }

  function formatDate(date, options = { month: "long", day: "numeric", year: "numeric" }) {
    return new Intl.DateTimeFormat("en-US", options).format(date);
  }

  function formatDuration(milliseconds, compact = true) {
    const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
    const minutes = Math.floor(seconds / 60);
    if (minutes === 0) return seconds ? `${seconds}${compact ? "s" : " sec"}` : "0m";
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours > 0) return compact ? `${hours}h ${rest}m` : `${hours} hr ${rest} min`;
    return compact ? `${minutes}m` : `${minutes} min`;
  }

  function daysBetween(startKey, endKey) {
    const start = parseDateKey(startKey);
    const end = parseDateKey(endKey);
    if (!start || !end) return 0;
    const startUtc = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    const endUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
    return Math.round((endUtc - startUtc) / 86400000);
  }

  function selectedHabit() {
    return data.habits.find((habit) => habit.id === selectedHabitId) || data.habits[0] || null;
  }

  function getHabitStats(habit) {
    if (!habit) return { completed: 0, partial: 0, missed: 0, total: 0, perfect: 0, rate: 0, current: 0, longest: 0 };
    const statuses = Object.entries(habit.entries).filter(([date]) => date >= habit.createdAt && date <= todayKey);
    const completed = statuses.filter(([, status]) => status === 1).length;
    const partial = statuses.filter(([, status]) => status === 2).length;
    const missed = statuses.filter(([, status]) => status === 3).length;
    const total = statuses.length;
    const perfect = completed;
    const rate = total ? Math.round((completed / total) * 100) : 0;
    const completeDates = new Set(statuses.filter(([, status]) => status === 1).map(([date]) => date));
    let cursor = todayKey;
    if (!completeDates.has(cursor)) cursor = localDateKey(dateFromOffset(new Date(), -1));
    let current = 0;
    while (completeDates.has(cursor)) {
      current += 1;
      cursor = localDateKey(dateFromOffset(parseDateKey(cursor), -1));
    }
    const dates = [...completeDates].sort();
    let longest = 0;
    let run = 0;
    let previous = null;
    dates.forEach((date) => {
      const currentDate = parseDateKey(date);
      if (previous && localDateKey(dateFromOffset(previous, 1)) === date) run += 1;
      else run = 1;
      longest = Math.max(longest, run);
      previous = currentDate;
    });
    return { completed, partial, missed, total, perfect, rate, current, longest };
  }

  function getTimerElapsed(now = Date.now()) {
    const timer = data.timer;
    return timer.elapsedMs + (timer.running && Number.isFinite(timer.startedAt) ? Math.max(0, now - timer.startedAt) : 0);
  }

  function getActiveTimerDelta(now = Date.now()) {
    const timer = data.timer;
    if (!timer.running || !Number.isFinite(timer.startedAt) || (timer.mode === "pomodoro" && timer.phase !== "focus")) return 0;
    return Math.max(0, now - timer.startedAt);
  }

  function getMetricSessions(now = Date.now()) {
    const sessions = data.sessions.map((session) => ({ ...session }));
    const delta = getActiveTimerDelta(now);
    if (!delta) return sessions;
    const timer = data.timer;
    const existing = sessions.find((session) => session.id === timer.sessionId);
    if (existing) existing.durationMs += delta;
    else sessions.push({
      id: timer.sessionId || "active-session",
      date: todayKey,
      subject: timer.subject,
      durationMs: timer.elapsedMs + delta,
      startedAt: timer.sessionStartedAt || now
    });
    return sessions;
  }

  /* التنقل وتحديث الملخص */
  const viewButtons = $$(".nav-link[data-view]");
  function switchView(view) {
    if (!TITLES[view]) return;
    $$(".view-panel").forEach((panel) => {
      const active = panel.id === `view-${view}`;
      panel.classList.toggle("active", active);
      panel.hidden = !active;
    });
    viewButtons.forEach((button) => {
      const active = button.dataset.view === view;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    $("#pageTitle").innerHTML = `${TITLES[view]}<span class="heading-period">.</span>`;
    if (view === "habits") renderHabits();
    if (view === "mood") renderMood();
    if (view === "statistics") renderStatistics();
  }

  viewButtons.forEach((button) => {
    if (button.classList.contains("active")) button.setAttribute("aria-current", "page");
    button.addEventListener("click", () => switchView(button.dataset.view));
  });
  $$("[data-go]").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.go)));

  function getPdfWorkerOrigin(value) {
    let url;
    try {
      url = new URL(value.trim());
    } catch {
      throw new Error("Enter the HTTPS URL of your summary Worker.");
    }
    const localHost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if ((url.protocol !== "https:" && !(localHost && url.protocol === "http:")) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Enter only your Worker’s base URL (HTTPS, or localhost for testing).");
    }
    return url.origin;
  }

  function updatePdfControls() {
    const connectionBusy = pdfConnecting || pdfLoading || pdfSummarizing;
    $("#pdfFileInput").disabled = pdfLoading;
    $("#pdfWorkerUrl").disabled = connectionBusy;
    $("#pdfAccessCode").disabled = connectionBusy;
    $("#pdfConnectButton").disabled = connectionBusy;
    $("#pdfDisconnectButton").disabled = connectionBusy;
    $("#pdfSummarizeButton").disabled = !pdfConnected || !pdfExtractedText || pdfSummarizing;
  }

  let pdfConnecting = false;

  function setPdfConnectionStatus(message, isError = false) {
    const status = $("#pdfConnectionStatus");
    status.textContent = message;
    status.classList.toggle("error", isError);
  }

  function setPdfSummaryStatus(message, isError = false) {
    const status = $("#pdfSummaryStatus");
    status.textContent = message;
    status.classList.toggle("error", isError);
  }

  $("#pdfConnectionForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pdfConnecting) return;
    pdfConnecting = true;
    pdfConnected = false;
    updatePdfControls();
    setPdfConnectionStatus("Checking your Worker…");
    try {
      const origin = getPdfWorkerOrigin($("#pdfWorkerUrl").value);
      const accessCode = $("#pdfAccessCode").value.trim();
      if (accessCode.length < 24 || accessCode.length > 128) {
        throw new Error("The access code must be between 24 and 128 characters.");
      }
      const response = await fetch(`${origin}/api/health`, {
        headers: { Authorization: `Bearer ${accessCode}` },
        cache: "no-store"
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof result.error === "string" ? result.error : "The Worker could not be reached.");
      }
      if (result.ready !== true) throw new Error("The Worker is not fully configured yet.");
      pdfWorkerOrigin = origin;
      pdfAccessCode = accessCode;
      pdfConnected = true;
      try {
        localStorage.setItem(PDF_API_URL_KEY, origin);
        sessionStorage.setItem(PDF_ACCESS_CODE_KEY, accessCode);
      } catch (error) {
        console.warn("Skyscraper could not remember the PDF connection for this tab:", error);
      }
      setPdfConnectionStatus("Connected. Your access code stays in this tab only.");
    } catch (error) {
      pdfWorkerOrigin = "";
      pdfAccessCode = "";
      setPdfConnectionStatus(error.message || "Could not connect. Check the URL and access code.", true);
    } finally {
      pdfConnecting = false;
      updatePdfControls();
    }
  });

  $("#pdfWorkerUrl").addEventListener("input", () => {
    pdfConnected = false;
    updatePdfControls();
  });
  $("#pdfAccessCode").addEventListener("input", () => {
    pdfConnected = false;
    updatePdfControls();
  });

  $("#pdfDisconnectButton").addEventListener("click", () => {
    clearPdfSummary();
    pdfConnected = false;
    pdfWorkerOrigin = "";
    pdfAccessCode = "";
    $("#pdfAccessCode").value = "";
    try {
      sessionStorage.removeItem(PDF_ACCESS_CODE_KEY);
      setPdfConnectionStatus("Disconnected. The access code was removed from this tab.");
    } catch (error) {
      console.error("Skyscraper could not clear the PDF access code from this tab:", error);
      setPdfConnectionStatus("Disconnected for now, but this tab could not clear the saved code. Close the tab to remove it.", true);
    }
    updatePdfControls();
  });

  try {
    $("#pdfWorkerUrl").value = localStorage.getItem(PDF_API_URL_KEY) || "";
    pdfAccessCode = sessionStorage.getItem(PDF_ACCESS_CODE_KEY) || "";
    $("#pdfAccessCode").value = pdfAccessCode;
  } catch (error) {
    console.warn("Skyscraper could not restore the PDF connection settings:", error);
  }

  function getPdfJs() {
    if (!pdfJsPromise) {
      pdfJsPromise = import(`https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDF_JS_VERSION}/pdf.min.mjs`)
        .then((pdfjs) => {
          pdfjs.GlobalWorkerOptions.workerSrc =
            `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDF_JS_VERSION}/pdf.worker.min.mjs`;
          return pdfjs;
        })
        .catch((error) => {
          pdfJsPromise = null;
          throw error;
        });
    }
    return pdfJsPromise;
  }

  function clearPdfSummary() {
    pdfOperationId += 1;
    if (pdfSummaryController) pdfSummaryController.abort();
    pdfSummaryController = null;
    pdfSummarizing = false;
    $("#pdfSummaryOutput").textContent = "";
    $("#pdfSummaryOutput").hidden = true;
    setPdfSummaryStatus("");
    updatePdfControls();
  }

  $("#pdfFileInput").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    clearPdfSummary();
    const operationId = ++pdfOperationId;
    pdfExtractedText = "";
    $("#pdfTextPreviewDetails").hidden = true;
    $("#pdfTextPreview").textContent = "";
    pdfLoading = true;
    updatePdfControls();
    $("#pdfUploadStatus").classList.remove("error");

    try {
      if (!file.name.toLowerCase().endsWith(".pdf") || file.size === 0) {
        throw new Error("Choose a non-empty PDF file.");
      }
      if (file.size > PDF_MAX_BYTES) throw new Error("This PDF is larger than the 15 MB limit.");
      $("#pdfUploadStatus").textContent = "Reading your PDF in this browser…";
      const bytes = new Uint8Array(await file.arrayBuffer());
      const header = new TextDecoder().decode(bytes.subarray(0, 1024));
      if (!header.includes("%PDF-")) throw new Error("This file does not look like a valid PDF.");

      const pdfjs = await getPdfJs();
      const loadingTask = pdfjs.getDocument({ data: bytes });
      const pdf = await loadingTask.promise;
      const pageCount = pdf.numPages;
      if (pageCount > PDF_MAX_PAGES) {
        await loadingTask.destroy();
        throw new Error(`This PDF has ${pageCount} pages. The limit is ${PDF_MAX_PAGES} pages.`);
      }

      const pages = [];
      let totalCharacters = 0;
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        if (operationId !== pdfOperationId) {
          await loadingTask.destroy();
          return;
        }
        $("#pdfUploadStatus").textContent = `Extracting text from page ${pageNumber} of ${pageCount}…`;
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const text = content.items.map((item) => {
          if (typeof item.str !== "string") return "";
          return `${item.str}${item.hasEOL ? "\n" : " "}`;
        }).join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
        if (text) {
          const pageChunk = `Page ${pageNumber}\n${text}`;
          totalCharacters += pageChunk.length + (pages.length ? 2 : 0);
          if (totalCharacters > PDF_MAX_TEXT_CHARACTERS) {
            await loadingTask.destroy();
            throw new Error("This PDF has more than 40,000 characters of text. Split it into smaller sections.");
          }
          pages.push(pageChunk);
        }
      }
      await loadingTask.destroy();
      if (operationId !== pdfOperationId) return;
      pdfExtractedText = pages.join("\n\n").trim();
      if (!pdfExtractedText) {
        throw new Error("No selectable text was found. Scanned PDFs need OCR, which Skyscraper does not support yet.");
      }
      $("#pdfTextPreview").textContent = pdfExtractedText.slice(0, 1800) +
        (pdfExtractedText.length > 1800 ? "\n\n… Preview shortened. The full extracted text will be summarized." : "");
      const pageLabel = pageCount === 1 ? "page" : "pages";
      $("#pdfFileSummary").textContent = `${file.name} · ${pageCount} ${pageLabel} · ${pdfExtractedText.length.toLocaleString()} characters`;
      $("#pdfTextPreviewDetails").hidden = false;
      $("#pdfUploadStatus").textContent = "Text extracted on this device. Nothing is sent until you choose Summarize PDF.";
    } catch (error) {
      if (operationId !== pdfOperationId) return;
      pdfExtractedText = "";
      $("#pdfUploadStatus").textContent = error.message || "Could not read this PDF. Try another file.";
      $("#pdfUploadStatus").classList.add("error");
    } finally {
      if (operationId === pdfOperationId) {
        pdfLoading = false;
        updatePdfControls();
      }
    }
  });

  $("#pdfSummarizeButton").addEventListener("click", async () => {
    if (!pdfConnected || !pdfExtractedText || pdfSummarizing) return;
    const operationId = ++pdfOperationId;
    pdfSummarizing = true;
    pdfSummaryController = new AbortController();
    updatePdfControls();
    $("#pdfSummaryOutput").textContent = "";
    $("#pdfSummaryOutput").hidden = true;
    setPdfSummaryStatus("Summarizing… Your document text is being sent to the configured AI service.");
    try {
      const response = await fetch(`${pdfWorkerOrigin}/api/summarize`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${pdfAccessCode}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          text: pdfExtractedText,
          style: $("#pdfSummaryStyle").value
        }),
        signal: pdfSummaryController.signal,
        cache: "no-store"
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof result.error === "string" ? result.error : "The AI service could not summarize this PDF.");
      }
      if (typeof result.summary !== "string" || !result.summary.trim()) {
        throw new Error("The AI service returned an empty summary. Try again with a shorter PDF.");
      }
      if (operationId !== pdfOperationId) return;
      $("#pdfSummaryOutput").textContent = result.summary;
      $("#pdfSummaryOutput").hidden = false;
      setPdfSummaryStatus("Summary ready. Skyscraper did not save it.");
    } catch (error) {
      if (operationId !== pdfOperationId || error.name === "AbortError") return;
      setPdfSummaryStatus(error.message || "Could not reach the AI service. Check your connection.", true);
    } finally {
      if (operationId === pdfOperationId) {
        pdfSummarizing = false;
        pdfSummaryController = null;
        updatePdfControls();
      }
    }
  });

  function applyTheme() {
    document.documentElement.dataset.theme = data.theme;
    const dark = data.theme === "dark";
    $("#themeLabel").textContent = dark ? "Light mode" : "Dark mode";
    $("#themeIcon").textContent = dark ? "☀" : "☾";
    $("#themeToggle").setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    $("#mobileThemeToggle").textContent = dark ? "☀" : "☾";
    document.querySelector('meta[name="theme-color"]').content = dark ? "#141c19" : "#f5f7f4";
  }

  function toggleTheme() {
    data.theme = data.theme === "dark" ? "light" : "dark";
    applyTheme();
    persist();
  }
  $("#themeToggle").addEventListener("click", toggleTheme);
  $("#mobileThemeToggle").addEventListener("click", toggleTheme);

  function renderHeader() {
    $("#headerDate").textContent = formatDate(new Date(), { weekday: "short", month: "short", day: "numeric" });
    $("#todayLabel").textContent = formatDate(new Date(), { weekday: "long", month: "long", day: "numeric" }).toUpperCase();
    const habitCount = data.habits.filter((habit) => habit.entries[todayKey] === 1).length;
    const todaysMinutes = getMetricSessions().filter((session) => session.date === todayKey).reduce((total, session) => total + session.durationMs, 0);
    const mood = data.moods[todayKey];
    $("#summaryHabit").textContent = `${habitCount}/${data.habits.length}`;
    $("#summaryStudy").textContent = formatDuration(todaysMinutes);
    $("#summaryMood").textContent = mood && mood.mood ? MOODS[mood.mood].emoji : "—";
  }

  function renderAll() {
    renderHeader();
    renderTimer();
    renderHabits();
    renderMood();
    renderStatistics();
  }

  /* إدارة العادات وشبكة الأيام */
  function renderHabitOptions() {
    const options = data.habits.map((habit) => `<option value="${escapeAttribute(habit.id)}">${escapeHTML(habit.name)}</option>`).join("");
    const statsCurrent = $("#statsHabitSelect").value;
    $("#statsHabitSelect").innerHTML = options || '<option value="">No habits yet</option>';
    if (data.habits.some((habit) => habit.id === statsCurrent)) $("#statsHabitSelect").value = statsCurrent;
    else if (data.habits.length) $("#statsHabitSelect").value = data.habits[0].id;
    $("#statsHabitSelect").disabled = data.habits.length === 0;
  }

  function renderHabits() {
    renderHabitOptions();
    if (!data.habits.some((habit) => habit.id === selectedHabitId)) selectedHabitId = data.habits[0] ? data.habits[0].id : null;
    const habit = selectedHabit();
    const stats = getHabitStats(habit);
    renderHabitCards();
    $("#habitRate").textContent = `${stats.rate}%`;
    $("#habitRateBar").style.width = `${stats.rate}%`;
    $("#perfectDays").textContent = stats.perfect;
    $("#totalEntries").textContent = stats.total;
    $("#currentStreak").innerHTML = `${stats.current} <small>${stats.current === 1 ? "day" : "days"}</small>`;
    $("#longestStreak").innerHTML = `${stats.longest} <small>${stats.longest === 1 ? "day" : "days"}</small>`;
    $("#heatmapHabitTitle").textContent = habit ? habit.name : "Habit activity";
    $("#heatmapPeriod").textContent = `Last ${habitRange} days`;
    $("#heatmapHint").textContent = habit ? "Click a square to cycle through statuses." : "Create your first habit to start tracking.";
    renderHabitWeek(habit);
    renderHeatmap(habit);
  }

  function renderHabitCards() {
    const list = $("#habitList");
    const statusLabels = ["Not tracked", "Completed", "Partially completed", "Missed"];
    const nextActions = ["Mark complete", "Mark partial", "Mark missed", "Clear status"];
    list.replaceChildren();
    $("#habitCount").textContent = `${data.habits.length} ${data.habits.length === 1 ? "habit" : "habits"}`;
    if (!data.habits.length) {
      const empty = document.createElement("article");
      empty.className = "habit-empty";
      const message = document.createElement("p");
      message.textContent = "Your habits are personal, so each one gets its own space. Add one to begin.";
      const addButton = document.createElement("button");
      addButton.type = "button";
      addButton.className = "button button-secondary";
      addButton.textContent = "Create your first habit";
      addButton.addEventListener("click", () => openHabitDialog("create"));
      empty.append(message, addButton);
      list.append(empty);
      return;
    }

    data.habits.forEach((habit) => {
      const status = habit.entries[todayKey] || 0;
      const selected = habit.id === selectedHabitId;
      const card = document.createElement("article");
      card.className = `habit-item${selected ? " selected" : ""}`;
      card.setAttribute("role", "listitem");

      const head = document.createElement("div");
      head.className = "habit-item-head";
      const titleWrap = document.createElement("div");
      titleWrap.className = "habit-item-title";
      const eyebrow = document.createElement("p");
      eyebrow.className = "eyebrow";
      eyebrow.textContent = "YOUR DAILY PRACTICE";
      const title = document.createElement("h3");
      title.textContent = habit.name;
      titleWrap.append(eyebrow, title);

      const tools = document.createElement("div");
      tools.className = "habit-item-tools";
      const editButton = document.createElement("button");
      editButton.type = "button";
      editButton.className = "text-button";
      editButton.textContent = "Rename";
      editButton.setAttribute("aria-label", `Rename ${habit.name}`);
      editButton.addEventListener("click", () => openHabitDialog("edit", habit));
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "text-button danger-text";
      deleteButton.textContent = "Delete";
      deleteButton.setAttribute("aria-label", `Delete ${habit.name}`);
      deleteButton.addEventListener("click", () => deleteHabit(habit));
      tools.append(editButton, deleteButton);
      head.append(titleWrap, tools);

      const today = document.createElement("div");
      today.className = "habit-item-today";
      const statusIcon = document.createElement("span");
      statusIcon.className = `today-status-icon level-${status}`;
      statusIcon.setAttribute("aria-hidden", "true");
      statusIcon.textContent = status === 1 ? "✓" : status === 2 ? "◐" : status === 3 ? "×" : "·";
      const statusCopy = document.createElement("div");
      statusCopy.className = "habit-item-status";
      const todayLabel = document.createElement("span");
      todayLabel.className = "stat-label";
      todayLabel.textContent = "TODAY";
      const currentStatus = document.createElement("strong");
      currentStatus.textContent = statusLabels[status];
      statusCopy.append(todayLabel, currentStatus);
      const checkButton = document.createElement("button");
      checkButton.type = "button";
      checkButton.className = "button button-secondary habit-check-button";
      checkButton.textContent = nextActions[status];
      checkButton.setAttribute("aria-label", `Update ${habit.name} status. Current status: ${statusLabels[status]}.`);
      checkButton.addEventListener("click", () => cycleHabitStatus(habit, todayKey));
      today.append(statusIcon, statusCopy, checkButton);

      const detailButton = document.createElement("button");
      detailButton.type = "button";
      detailButton.className = "habit-detail-button";
      detailButton.setAttribute("aria-pressed", String(selected));
      detailButton.textContent = selected ? "Showing weekly details" : "View weekly details";
      detailButton.addEventListener("click", () => {
        selectedHabitId = habit.id;
        $("#statsHabitSelect").value = habit.id;
        renderHabits();
        renderStatistics();
      });

      card.append(head, today, detailButton);
      list.append(card);
    });
  }

  function renderHabitWeek(habit) {
    const grid = $("#habitWeekGrid");
    const weekStart = startOfWeek(new Date());
    const statuses = ["Not tracked", "Completed", "Partially completed", "Missed"];
    const markers = ["·", "✓", "◐", "×"];
    let completed = 0;
    let tracked = 0;
    grid.replaceChildren();
    for (let index = 0; index < 7; index += 1) {
      const date = dateFromOffset(weekStart, index);
      const key = localDateKey(date);
      const status = habit ? habit.entries[key] || 0 : 0;
      const unavailable = !habit || key > todayKey || key < habit.createdAt;
      if (!unavailable && status > 0) tracked += 1;
      if (!unavailable && status === 1) completed += 1;
      const button = document.createElement("button");
      button.type = "button";
      button.className = `week-day status-${status}${key === todayKey ? " today" : ""}${unavailable ? " unavailable" : ""}`;
      button.disabled = unavailable;
      button.setAttribute("aria-label", `${formatDate(date, { weekday: "long", month: "long", day: "numeric" })}: ${statuses[status]}`);
      const weekday = document.createElement("span");
      weekday.className = "week-day-name";
      weekday.textContent = formatDate(date, { weekday: "short" });
      const number = document.createElement("span");
      number.className = "week-day-number";
      number.textContent = String(date.getDate());
      const marker = document.createElement("span");
      marker.className = "week-day-marker";
      marker.textContent = markers[status];
      button.append(weekday, number, marker);
      button.addEventListener("click", () => cycleHabitStatus(habit, key));
      grid.append(button);
    }
    $("#habitWeekSummary").textContent = habit
      ? `${completed} completed · ${tracked} tracked`
      : "Create a habit to see your week.";
  }

  function renderHeatmap(habit) {
    const grid = $("#heatmapGrid");
    const weekdayLabels = $("#weekdayLabels");
    const monthLabels = $("#monthLabels");
    grid.replaceChildren();
    weekdayLabels.innerHTML = "<span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span>";
    monthLabels.replaceChildren();
    const start = dateFromOffset(new Date(), -(habitRange - 1));
    const mondayOffset = (start.getDay() + 6) % 7;
    const cells = [];
    for (let i = 0; i < mondayOffset; i += 1) cells.push(null);
    for (let i = 0; i < habitRange; i += 1) cells.push(dateFromOffset(start, i));
    while (cells.length % 7) cells.push(null);
    const columns = cells.length / 7;
    grid.style.gridTemplateColumns = `repeat(${columns}, 11px)`;
    let previousMonth = -1;
    cells.forEach((date, index) => {
      if (!date) {
        const blank = document.createElement("span");
        blank.className = "heat-cell-placeholder";
        grid.append(blank);
        return;
      }
      const key = localDateKey(date);
      if (date.getMonth() !== previousMonth) {
        const label = document.createElement("span");
        label.className = "month-label";
        label.style.left = `${Math.floor(index / 7) * 15}px`;
        label.textContent = formatDate(date, { month: "short" });
        monthLabels.append(label);
        previousMonth = date.getMonth();
      }
      const status = habit ? habit.entries[key] || 0 : 0;
      const cell = document.createElement("button");
      cell.type = "button";
      const unavailable = !habit || key > todayKey || key < habit.createdAt;
      cell.className = `heat-cell level-${status}${unavailable ? " future" : ""}`;
      cell.setAttribute("role", "gridcell");
      const description = status === 1 ? "Completed" : status === 2 ? "Partially completed" : status === 3 ? "Missed" : "Not tracked";
      cell.setAttribute("aria-label", `${formatDate(date, { month: "long", day: "numeric", year: "numeric" })}: ${description}`);
      cell.title = `${formatDate(date, { month: "short", day: "numeric" })} · ${description}`;
      cell.disabled = unavailable;
      cell.addEventListener("click", () => cycleHabitStatus(habit, key));
      grid.append(cell);
    });
  }

  function cycleHabitStatus(habit, date) {
    if (!habit || date > todayKey) return;
    const current = habit.entries[date] || 0;
    const next = STATUS_CYCLE[(STATUS_CYCLE.indexOf(current) + 1) % STATUS_CYCLE.length];
    if (next === 0) delete habit.entries[date];
    else habit.entries[date] = next;
    persist();
    renderHabits();
    renderHeader();
    renderStatistics();
  }

  $$(".range-button").forEach((button) => button.addEventListener("click", () => {
    habitRange = Number(button.dataset.days);
    $$(".range-button").forEach((item) => item.classList.toggle("active", item === button));
    renderHabits();
  }));
  $("#statsHabitSelect").addEventListener("change", () => {
    selectedHabitId = $("#statsHabitSelect").value;
    renderHabits();
    renderStatistics();
  });
  $("#addHabitButton").addEventListener("click", () => openHabitDialog("create"));
  function deleteHabit(habit) {
    if (!window.confirm(`Delete "${habit.name}" and all of its history? This cannot be undone.`)) return;
    data.habits = data.habits.filter((item) => item.id !== habit.id);
    if (selectedHabitId === habit.id) selectedHabitId = data.habits[0] ? data.habits[0].id : null;
    persist();
    renderHabitOptions();
    renderHabits();
    renderStatistics();
    renderHeader();
    showToast("Habit deleted.");
  }

  function openHabitDialog(mode, habit = null) {
    habitDialogMode = mode;
    editingHabitId = habit ? habit.id : null;
    $("#habitDialogEyebrow").textContent = mode === "edit" ? "MAKE IT YOURS" : "START SOMETHING GOOD";
    $("#habitDialogTitle").textContent = mode === "edit" ? "Rename your habit" : "Create a habit";
    $("#habitNameInput").value = habit ? habit.name : "";
    $("#saveHabitButton").textContent = mode === "edit" ? "Save changes" : "Save habit";
    $("#habitDialog").showModal();
    $("#habitNameInput").focus();
  }

  $("#habitForm").addEventListener("submit", (event) => {
    if (event.submitter && event.submitter.value === "cancel") return;
    event.preventDefault();
    const name = $("#habitNameInput").value.trim();
    if (!name) {
      $("#habitNameInput").setCustomValidity("Please enter a habit name.");
      $("#habitNameInput").reportValidity();
      return;
    }
    $("#habitNameInput").setCustomValidity("");
    if (habitDialogMode === "edit") {
      const habit = data.habits.find((item) => item.id === editingHabitId);
      if (!habit) return;
      habit.name = name.slice(0, 40);
    } else {
      const habit = { id: id(), name: name.slice(0, 40), createdAt: todayKey, entries: {} };
      data.habits.push(habit);
      selectedHabitId = habit.id;
    }
    persist();
    $("#habitDialog").close();
    renderHabitOptions();
    if (habitDialogMode === "create") $("#statsHabitSelect").value = selectedHabitId;
    renderHabits();
    renderStatistics();
    renderHeader();
    showToast(habitDialogMode === "edit" ? "Habit name updated." : "Your new habit is ready.");
  });

  $("#habitNameInput").addEventListener("input", () => $("#habitNameInput").setCustomValidity(""));

  /* تسجيل المزاج والملاحظات */
  function getMoodDraft() {
    if (moodDraftDate !== selectedMoodDate || !moodDraft) {
      const saved = data.moods[selectedMoodDate];
      moodDraftDate = selectedMoodDate;
      moodDraft = {
        mood: saved ? saved.mood : null,
        note: saved ? saved.note : "",
        weather: saved && saved.weather ? saved.weather : ""
      };
    }
    return moodDraft;
  }

  function moodDraftHasChanges() {
    const draft = getMoodDraft();
    const saved = data.moods[selectedMoodDate];
    return draft.mood !== (saved ? saved.mood : null) ||
      draft.note !== (saved ? saved.note : "") ||
      draft.weather !== (saved && saved.weather ? saved.weather : "");
  }

  function moodPromptForDate(dateKey) {
    const date = parseDateKey(dateKey);
    const dayNumber = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
    const baseDay = Math.floor(Date.UTC(2026, 0, 1) / 86400000);
    const promptIndex = ((dayNumber - baseDay) % MOOD_PROMPTS.length + MOOD_PROMPTS.length) % MOOD_PROMPTS.length;
    return MOOD_PROMPTS[promptIndex];
  }

  function selectMoodDate(dateKey) {
    if (dateKey === selectedMoodDate) return;
    if (moodDraftHasChanges() && !window.confirm("Discard your unsaved mood check-in?")) return;
    selectedMoodDate = dateKey;
    moodDraft = null;
    moodDraftDate = null;
    renderMood();
  }

  function renderMood() {
    const date = parseDateKey(selectedMoodDate) || new Date();
    const entry = data.moods[selectedMoodDate];
    const draft = getMoodDraft();
    const isFutureDate = selectedMoodDate > todayKey;
    $("#moodDateLabel").textContent = selectedMoodDate === todayKey ? "Today's check-in" : `Check-in for ${formatDate(date)}`;
    $("#moodNotesLabel").textContent = selectedMoodDate === todayKey ? "A few words about today" : `A few words about ${formatDate(date, { month: "short", day: "numeric" })}`;
    $("#moodPrompt").textContent = moodPromptForDate(selectedMoodDate);
    $$(".mood-option").forEach((button) => {
      const selected = draft.mood === button.dataset.mood;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
      button.disabled = isFutureDate;
    });
    $("#moodNotes").value = draft.note;
    $("#notesCount").textContent = `${$("#moodNotes").value.length} / 500`;
    $("#moodWeather").value = draft.weather;
    $("#moodWeather").disabled = isFutureDate;
    $("#moodNotes").disabled = isFutureDate;
    $("#saveMoodButton").disabled = isFutureDate;
    $("#saveMoodButton").textContent = entry ? "Update check-in" : "Save check-in";
    $("#notesSaveState").textContent = moodDraftHasChanges() ? "Unsaved changes" : entry ? "Your check-in is saved" : "Your check-in is saved when you tap save";
    $("#moodSaveHint").textContent = isFutureDate
      ? "Future check-ins aren't available."
      : moodDraftHasChanges() ? "Save when you're ready." : "Choose a mood, weather, or add a note.";
    $("#nextMonth").disabled = calendarMonth.getFullYear() === new Date().getFullYear() && calendarMonth.getMonth() === new Date().getMonth();
    renderMoodCalendar();
    renderSelectedMoodEntry();
  }

  function renderMoodCalendar() {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();
    $("#calendarMonthTitle").textContent = formatDate(calendarMonth, { month: "long", year: "numeric" });
    const calendar = $("#moodCalendar");
    calendar.replaceChildren();
    const first = new Date(year, month, 1);
    const mondayOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    for (let i = 0; i < mondayOffset; i += 1) {
      const spacer = document.createElement("span");
      spacer.className = "calendar-day outside";
      spacer.setAttribute("aria-hidden", "true");
      calendar.append(spacer);
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(year, month, day);
      const key = localDateKey(date);
      const entry = data.moods[key];
      const button = document.createElement("button");
      button.type = "button";
      button.className = `calendar-day${key === todayKey ? " today" : ""}${key === selectedMoodDate ? " selected" : ""}${entry && entry.mood ? ` has-mood mood-${entry.mood}` : ""}`;
      button.textContent = String(day);
      button.disabled = key > todayKey;
      button.setAttribute("role", "gridcell");
      button.setAttribute("aria-label", `${formatDate(date, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}${entry && entry.mood ? `, ${MOODS[entry.mood].label}` : entry && entry.note ? ", a note is saved" : entry && entry.weather ? ", weather saved" : ", no mood recorded"}`);
      button.addEventListener("click", () => {
        selectMoodDate(key);
      });
      calendar.append(button);
    }
    const remainder = calendar.children.length % 7;
    if (remainder) {
      for (let i = remainder; i < 7; i += 1) {
        const spacer = document.createElement("span");
        spacer.className = "calendar-day outside";
        spacer.setAttribute("aria-hidden", "true");
        calendar.append(spacer);
      }
    }
  }

  function renderSelectedMoodEntry() {
    const container = $("#selectedMoodEntry");
    container.replaceChildren();
    const entry = data.moods[selectedMoodDate];
    const date = parseDateKey(selectedMoodDate);
    const dateLabel = formatDate(date, { month: "short", day: "numeric" });
    if (!entry) {
      const message = document.createElement("span");
      message.textContent = selectedMoodDate > todayKey ? "Future check-ins aren't available." : `No check-in for ${dateLabel}.`;
      container.append(message);
      return;
    }
    const description = document.createElement("span");
    description.innerHTML = `<strong>${escapeHTML(dateLabel)}:</strong> ${entry.mood ? `${MOODS[entry.mood].emoji} ${escapeHTML(MOODS[entry.mood].label)}` : "Check-in"}${entry.weather ? ` · Weather: ${escapeHTML(WEATHER_TYPES[entry.weather])}` : ""}${entry.note ? ` · ${escapeHTML(entry.note)}` : ""}`;
    container.append(description);
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "text-button danger-text delete-mood";
    deleteButton.textContent = "Delete check-in";
    deleteButton.addEventListener("click", () => {
      if (!window.confirm(`Delete the mood check-in for ${dateLabel}?`)) return;
      delete data.moods[selectedMoodDate];
      moodDraft = null;
      moodDraftDate = null;
      persist();
      renderMood();
      renderHeader();
      showToast("Mood check-in deleted.");
    });
    container.append(deleteButton);
  }

  $$(".mood-option").forEach((button) => button.addEventListener("click", () => {
    if (selectedMoodDate > todayKey) return;
    getMoodDraft().mood = button.dataset.mood;
    renderMood();
  }));

  $("#moodNotes").addEventListener("input", () => {
    getMoodDraft().note = $("#moodNotes").value.slice(0, 500);
    $("#notesCount").textContent = `${getMoodDraft().note.length} / 500`;
    $("#notesSaveState").textContent = "Unsaved changes";
    $("#moodSaveHint").textContent = "Save when you're ready.";
  });
  $("#moodWeather").addEventListener("change", () => {
    getMoodDraft().weather = $("#moodWeather").value;
    $("#notesSaveState").textContent = "Unsaved changes";
    $("#moodSaveHint").textContent = "Save when you're ready.";
  });
  $("#moodForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if (selectedMoodDate > todayKey) return;
    const draft = getMoodDraft();
    const note = draft.note.trim();
    if (!draft.mood && !note && !draft.weather) {
      showToast("Choose a mood, weather, or add a note before saving.");
      return;
    }
    data.moods[selectedMoodDate] = { mood: draft.mood, note, weather: draft.weather || null };
    moodDraft = null;
    moodDraftDate = null;
    persist();
    renderMood();
    renderHeader();
    showToast("Mood check-in saved.");
  });
  $("#previousMonth").addEventListener("click", () => {
    calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1);
    renderMoodCalendar();
  });
  $("#nextMonth").addEventListener("click", () => {
    const currentMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const next = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1);
    if (next <= currentMonth) calendarMonth = next;
    renderMoodCalendar();
  });

  /* المؤقت وحفظ الجلسات بدقة */
  function timerTargetMs() {
    const timer = data.timer;
    if (timer.mode === "pomodoro") {
      const minutes = timer.phase === "longBreak"
        ? data.settings.longBreakMinutes
        : timer.phase === "break" ? data.settings.breakMinutes : data.settings.focusMinutes;
      return minutes * 60000;
    }
    if (timer.mode === "custom") return data.settings.customMinutes * 60000;
    return Infinity;
  }

  function timerDisplayState(elapsed) {
    const timer = data.timer;
    const target = timerTargetMs();
    const seconds = timer.mode === "stopwatch"
      ? Math.floor(elapsed / 1000)
      : Math.floor(Math.max(0, target - elapsed) / 1000);
    return `${timer.mode}:${timer.phase}:${timer.running}:${seconds}`;
  }

  function formatClock(milliseconds, hoursAlways = false) {
    const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hoursAlways || hours > 0) return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function ensureTimerSession() {
    const timer = data.timer;
    if (!timer.sessionId) {
      timer.sessionId = id();
      timer.sessionStartedAt = Date.now();
    }
  }

  function upsertStudySession(durationMs) {
    if (!Number.isFinite(durationMs) || durationMs <= 0 || !data.timer.sessionId) return false;
    const existing = data.sessions.find((session) => session.id === data.timer.sessionId);
    const startedAt = data.timer.sessionStartedAt || Date.now();
    const session = {
      id: data.timer.sessionId,
      date: localDateKey(new Date(startedAt)),
      subject: data.timer.subject,
      durationMs: Math.floor(durationMs),
      startedAt
    };
    if (existing) Object.assign(existing, session);
    else data.sessions.push(session);
    return true;
  }

  function saveTimerSession() {
    const timer = data.timer;
    if (timer.mode === "pomodoro") {
      if (timer.phase === "focus" && timer.elapsedMs > 0) upsertStudySession(timer.elapsedMs);
    } else if (timer.elapsedMs > 0) {
      upsertStudySession(timer.elapsedMs);
    }
    persist();
  }

  function beginTimer() {
    const timer = data.timer;
    if (timer.running) return;
    if (timer.mode !== "pomodoro" || timer.phase === "focus") ensureTimerSession();
    timer.running = true;
    timer.startedAt = Date.now();
    $("#timerState").textContent = timer.phase === "focus"
      ? "You're doing great"
      : timer.phase === "longBreak" ? "Take a well-earned longer reset" : "A moment to recharge";
    persist();
    renderTimer();
  }

  function pauseTimer() {
    const timer = data.timer;
    if (!timer.running) return;
    if (timer.mode !== "stopwatch" && getTimerElapsed() >= timerTargetMs()) {
      processTimer();
      return;
    }
    timer.elapsedMs = getTimerElapsed();
    timer.running = false;
    timer.startedAt = null;
    saveTimerSession();
    renderTimer();
    renderStatistics();
    renderHeader();
    showToast("Timer paused. Your focus time is saved.");
  }

  function finishTimer() {
    const timer = data.timer;
    timer.running = false;
    timer.startedAt = null;
    timer.elapsedMs = timerTargetMs();
    if (timer.mode === "pomodoro" && timer.phase === "focus") {
      upsertStudySession(timer.elapsedMs);
      timer.completedRounds = Math.min(4, timer.completedRounds + 1);
      timer.phase = timer.completedRounds >= 4 ? "longBreak" : "break";
      timer.elapsedMs = 0;
      timer.sessionId = null;
      timer.sessionStartedAt = null;
      timer.running = true;
      timer.startedAt = Date.now();
      persist();
      showToast(timer.phase === "longBreak" ? "Focus round complete! Your long break has started." : "Focus round complete! Your short break has started.");
    } else {
      saveTimerSession();
      showToast(timer.mode === "custom" ? "Custom timer complete. Well done!" : "Break complete. Ready to focus again?");
      if (timer.mode === "pomodoro") {
        if (timer.phase === "longBreak") timer.completedRounds = 0;
        timer.phase = "focus";
        timer.elapsedMs = 0;
        timer.sessionId = null;
        timer.sessionStartedAt = null;
      }
    }
    renderTimer();
    renderStatistics();
    renderHeader();
  }

  function processTimer() {
    const timer = data.timer;
    if (!timer.running) return;
    let elapsed = getTimerElapsed();
    if (timer.mode === "stopwatch") {
      if (timerDisplayState(elapsed) !== lastTimerRenderState) renderTimer(elapsed);
      return;
    }
    let transitions = 0;
    while (elapsed >= timerTargetMs() && timer.running && transitions < 4) {
      const target = timerTargetMs();
      const overflow = elapsed - target;
      if (timer.mode === "custom") {
        finishTimer();
        return;
      }
      if (timer.phase === "focus") {
        upsertStudySession(target);
        timer.completedRounds = Math.min(4, timer.completedRounds + 1);
        timer.phase = timer.completedRounds >= 4 ? "longBreak" : "break";
        timer.sessionId = null;
        timer.sessionStartedAt = null;
        showToast(timer.phase === "longBreak" ? "Focus round complete! Your long break has started." : "Focus round complete! Your short break has started.");
      } else {
        const completedLongBreak = timer.phase === "longBreak";
        if (completedLongBreak) timer.completedRounds = 0;
        timer.phase = "focus";
        ensureTimerSession();
        showToast(completedLongBreak ? "Long break complete. Round 1 of 4 is ready." : "Short break complete. Time for another focus round.");
      }
      timer.elapsedMs = 0;
      timer.startedAt = Date.now() - overflow;
      elapsed = overflow;
      transitions += 1;
    }
    if (transitions) {
      persist();
      renderStatistics();
      renderHeader();
    }
    if (timerDisplayState(elapsed) !== lastTimerRenderState) renderTimer();
  }

  function resetTimer() {
    const timer = data.timer;
    if (timer.running) {
      timer.elapsedMs = getTimerElapsed();
      timer.running = false;
      timer.startedAt = null;
    }
    saveTimerSession();
    timer.elapsedMs = 0;
    timer.startedAt = null;
    timer.running = false;
    timer.phase = "focus";
    timer.completedRounds = 0;
    timer.sessionId = null;
    timer.sessionStartedAt = null;
    persist();
    renderTimer();
    renderStatistics();
    renderHeader();
    showToast("Timer reset.");
  }

  function renderTimer(explicitElapsed) {
    const timer = data.timer;
    const elapsed = Number.isFinite(explicitElapsed) ? explicitElapsed : getTimerElapsed();
    const target = timerTargetMs();
    const remaining = Number.isFinite(target) ? Math.max(0, target - elapsed) : elapsed;
    const clock = timer.mode === "stopwatch" ? formatClock(elapsed, true) : formatClock(remaining);
    $("#timerDisplay").textContent = clock;
    lastTimerRenderState = timerDisplayState(elapsed);
    const timerTask = timer.mode === "pomodoro" && timer.phase !== "focus"
      ? timer.phase === "longBreak" ? "long break" : "break"
      : "focus";
    $("#timerStart").innerHTML = timer.running
      ? `Pause ${timerTask} <span>Ⅱ</span>`
      : `${elapsed > 0 ? "Resume" : "Start"} ${timerTask} <span>→</span>`;
    $("#timerCaption").textContent = timer.mode === "pomodoro"
      ? timer.phase === "longBreak" ? "LONG BREAK" : timer.phase === "break" ? "SHORT BREAK" : "FOCUS SESSION"
      : timer.mode === "custom" ? "CUSTOM SESSION" : "STOPWATCH";
    $("#timerState").textContent = timer.running
      ? timer.phase === "longBreak" ? "Take a well-earned longer reset" : timer.phase === "break" ? "A moment to recharge" : "You're doing great"
      : elapsed > 0 ? "Paused — pick up when you're ready" : "Ready when you are";
    $("#timerHelper").textContent = timer.running
      ? "Timer keeps time accurately, even in the background."
      : timer.mode === "pomodoro" ? "Study time is recorded during focus rounds only." : "Your focus time is saved automatically.";
    const progress = Number.isFinite(target) ? Math.min(1, elapsed / target) : (elapsed % 3600000) / 3600000;
    const progressPercent = Math.round(progress * 100);
    $("#timerProgress").style.width = `${progressPercent}%`;
    $("#timerProgressBar").setAttribute("aria-valuenow", String(progressPercent));
    $("#timerProgressBar").classList.toggle("on-break", timer.phase !== "focus");
    $("#pomodoroRounds").classList.toggle("hidden", timer.mode !== "pomodoro");
    const completedRounds = timer.completedRounds || 0;
    $("#pomodoroRoundLabel").textContent = timer.phase === "longBreak"
      ? "4 ROUNDS COMPLETE"
      : `ROUND ${Math.min(completedRounds + 1, 4)} OF 4`;
    $$(".round-dots i").forEach((dot, index) => {
      dot.classList.toggle("completed", index < completedRounds);
      dot.classList.toggle("current", index === completedRounds && timer.phase !== "longBreak");
    });
    $$(".timer-tab").forEach((button) => {
      const active = button.dataset.mode === timer.mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      button.disabled = timer.running;
    });
    $("#timerSettings").classList.toggle("hidden", timer.mode !== "pomodoro");
    $("#customSetting").classList.toggle("hidden", timer.mode !== "custom");
    $("#subjectSelect").value = timer.subject;
    $("#subjectSelect").disabled = timer.running;
    $("#focusMinutes").value = data.settings.focusMinutes;
    $("#breakMinutes").value = data.settings.breakMinutes;
    $("#longBreakMinutes").value = data.settings.longBreakMinutes;
    $("#customMinutes").value = data.settings.customMinutes;
    $("#focusMinutes").disabled = timer.running;
    $("#breakMinutes").disabled = timer.running;
    $("#longBreakMinutes").disabled = timer.running;
    $("#customMinutes").disabled = timer.running;
    const todays = getMetricSessions().filter((session) => session.date === todayKey);
    const todayFocus = todays.reduce((sum, session) => sum + session.durationMs, 0);
    $("#focusToday").textContent = formatDuration(todayFocus);
    $("#completedSessions").textContent = data.sessions.length;
    const recent = [...getMetricSessions()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 3);
    const recentContainer = $("#recentSessions");
    recentContainer.replaceChildren();
    if (!recent.length) {
      const empty = document.createElement("p");
      empty.className = "empty-small";
      empty.textContent = "Your completed sessions will show up here.";
      recentContainer.append(empty);
    } else {
      recent.forEach((session) => {
        const row = document.createElement("div");
        row.className = "recent-session";
        const title = document.createElement("span");
        title.textContent = session.subject;
        const duration = document.createElement("span");
        const activeId = data.timer.sessionId || "active-session";
        duration.textContent = `${formatDuration(session.durationMs)}${data.timer.running && session.id === activeId ? " · in progress" : ""}`;
        row.append(title, duration);
        recentContainer.append(row);
      });
    }
  }

  $("#timerStart").addEventListener("click", () => data.timer.running ? pauseTimer() : beginTimer());
  $("#timerReset").addEventListener("click", resetTimer);
  $$(".timer-tab").forEach((button) => button.addEventListener("click", () => {
    if (data.timer.running || button.dataset.mode === data.timer.mode) return;
    saveTimerSession();
    if (data.timer.phase === "longBreak") data.timer.completedRounds = 0;
    data.timer.mode = button.dataset.mode;
    data.timer.elapsedMs = 0;
    data.timer.startedAt = null;
    data.timer.phase = "focus";
    data.timer.sessionId = null;
    data.timer.sessionStartedAt = null;
    persist();
    renderTimer();
  }));
  $("#subjectSelect").addEventListener("change", (event) => {
    if (data.timer.running) return;
    data.timer.subject = event.target.value;
    persist();
  });
  [
    ["focusMinutes", "focusMinutes", 1, 180],
    ["breakMinutes", "breakMinutes", 1, 60],
    ["longBreakMinutes", "longBreakMinutes", 1, 60],
    ["customMinutes", "customMinutes", 1, 600]
  ].forEach(([elementId, setting, min, max]) => {
    $(`#${elementId}`).addEventListener("change", (event) => {
      data.settings[setting] = clampNumber(event.target.value, min, max, data.settings[setting]);
      event.target.value = data.settings[setting];
      persist();
      renderTimer();
    });
  });
  window.setInterval(processTimer, 250);
  window.setInterval(() => {
    if (!data.timer.running) return;
    renderHeader();
    if ($("#view-statistics").classList.contains("active") && Date.now() - lastLiveStatsRefresh >= 5000) {
      renderStatistics();
      lastLiveStatsRefresh = Date.now();
    }
  }, 1000);
  window.setInterval(() => {
    const currentDate = localDateKey(new Date());
    if (currentDate === todayKey) return;
    const previousDate = todayKey;
    todayKey = currentDate;
    if (selectedMoodDate === previousDate) selectedMoodDate = currentDate;
    calendarMonth = new Date();
    calendarMonth.setDate(1);
    renderAll();
  }, 30000);
  window.addEventListener("beforeunload", () => {
    if (data.timer.running) persist(false);
  });

  /* احتساب الإحصائيات من الجلسات الفعلية */
  function startOfWeek(date) {
    const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    result.setDate(result.getDate() - ((result.getDay() + 6) % 7));
    return result;
  }

  function renderStatistics() {
    const sessions = data.sessions;
    const metricSessions = getMetricSessions();
    const totalMs = metricSessions.reduce((sum, session) => sum + session.durationMs, 0);
    const earliest = metricSessions.length ? metricSessions.reduce((min, session) => session.date < min ? session.date : min, metricSessions[0].date) : todayKey;
    const daySpan = Math.max(1, daysBetween(earliest, todayKey) + 1);
    $("#statTotalTime").textContent = formatDuration(totalMs);
    $("#statTotalSessions").textContent = sessions.length;
    $("#statDailyAverage").textContent = formatDuration(totalMs / daySpan);
    const weekStart = startOfWeek(new Date());
    const weekEndKey = localDateKey(dateFromOffset(weekStart, 7));
    const weekStartKey = localDateKey(weekStart);
    const monthPrefix = todayKey.slice(0, 7);
    const weekly = metricSessions.filter((session) => session.date >= weekStartKey && session.date < weekEndKey);
    const monthly = metricSessions.filter((session) => session.date.startsWith(monthPrefix));
    $("#weeklyTime").textContent = formatDuration(weekly.reduce((sum, session) => sum + session.durationMs, 0));
    $("#weeklySessions").textContent = `${weekly.length} ${weekly.length === 1 ? "session" : "sessions"}`;
    $("#monthlyTime").textContent = formatDuration(monthly.reduce((sum, session) => sum + session.durationMs, 0));
    $("#monthlySessions").textContent = `${monthly.length} ${monthly.length === 1 ? "session" : "sessions"}`;
    renderStudyChart(weekStart, metricSessions);
    renderSubjectBreakdown(metricSessions);
    renderSessionHistory(metricSessions);
    const habit = data.habits.find((item) => item.id === $("#statsHabitSelect").value) || data.habits[0] || null;
    const stats = getHabitStats(habit);
    $("#statsHabitRate").textContent = `${stats.rate}%`;
    $("#statsHabitRateBar").style.width = `${stats.rate}%`;
    $("#statsCompleted").textContent = stats.completed;
    $("#statsPartial").textContent = stats.partial;
    $("#statsMissed").textContent = stats.missed;
    $("#statsEntries").textContent = stats.total;
    $("#statsCurrentStreak").textContent = `${stats.current} ${stats.current === 1 ? "day" : "days"}`;
    $("#statsLongestStreak").textContent = `${stats.longest} ${stats.longest === 1 ? "day" : "days"}`;
  }

  function renderStudyChart(weekStart, sessions) {
    const chart = $("#studyChart");
    chart.replaceChildren();
    const daily = [];
    for (let i = 0; i < 7; i += 1) {
      const date = dateFromOffset(weekStart, i);
      const key = localDateKey(date);
      const milliseconds = sessions.filter((session) => session.date === key).reduce((sum, session) => sum + session.durationMs, 0);
      daily.push({ date, key, milliseconds });
    }
    const max = Math.max(1, ...daily.map((day) => day.milliseconds));
    daily.forEach((day) => {
      const column = document.createElement("div");
      column.className = `chart-day${day.key === todayKey ? " today" : ""}`;
      const value = document.createElement("span");
      value.className = "chart-day-value";
      value.textContent = day.milliseconds ? formatDuration(day.milliseconds) : "";
      const track = document.createElement("div");
      track.className = "chart-bar-track";
      const bar = document.createElement("div");
      bar.className = "chart-bar";
      bar.style.height = `${day.milliseconds ? Math.max(4, (day.milliseconds / max) * 100) : 2}%`;
      bar.title = `${formatDate(day.date, { weekday: "long" })}: ${formatDuration(day.milliseconds)}`;
      track.append(bar);
      const label = document.createElement("span");
      label.className = "chart-day-label";
      label.textContent = formatDate(day.date, { weekday: "short" });
      column.append(value, track, label);
      chart.append(column);
    });
  }

  function renderSubjectBreakdown(sessions) {
    const container = $("#subjectBreakdown");
    container.replaceChildren();
    const totals = new Map();
    sessions.forEach((session) => totals.set(session.subject, (totals.get(session.subject) || 0) + session.durationMs));
    const rows = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "empty-small";
      empty.textContent = "Your subject breakdown will appear after a study session.";
      container.append(empty);
      return;
    }
    const max = rows[0][1];
    rows.forEach(([subject, duration]) => {
      const row = document.createElement("div");
      row.className = "subject-row";
      const label = document.createElement("span");
      label.textContent = subject;
      const bar = document.createElement("div");
      bar.className = "subject-bar";
      const fill = document.createElement("span");
      fill.style.width = `${(duration / max) * 100}%`;
      bar.append(fill);
      const time = document.createElement("strong");
      time.textContent = formatDuration(duration);
      row.append(label, bar, time);
      container.append(row);
    });
  }

  function renderSessionHistory(sessions) {
    const container = $("#sessionHistory");
    const ordered = [...sessions].sort((a, b) => b.startedAt - a.startedAt);
    const activeId = data.timer.running && (data.timer.mode !== "pomodoro" || data.timer.phase === "focus")
      ? data.timer.sessionId || "active-session"
      : null;
    $("#sessionHistoryCount").textContent = `${data.sessions.length} saved${activeId ? " · 1 in progress" : ""}`;
    container.replaceChildren();
    if (!ordered.length) {
      const empty = document.createElement("p");
      empty.className = "empty-small";
      empty.textContent = "Your study sessions will appear here after you pause or finish a timer.";
      container.append(empty);
      return;
    }
    ordered.forEach((session) => {
      const row = document.createElement("div");
      row.className = "history-row";
      row.setAttribute("role", "listitem");
      const detail = document.createElement("div");
      detail.className = "history-detail";
      const subject = document.createElement("strong");
      subject.textContent = session.subject;
      const date = document.createElement("span");
      const sessionDate = parseDateKey(session.date);
      const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(session.startedAt));
      date.textContent = `${formatDate(sessionDate, { month: "short", day: "numeric", year: "numeric" })} · ${time}`;
      detail.append(subject, date);
      const duration = document.createElement("strong");
      duration.className = "history-duration";
      duration.textContent = formatDuration(session.durationMs);
      if (session.id === activeId) {
        const status = document.createElement("span");
        status.className = "history-active";
        status.textContent = "In progress";
        detail.append(status);
      }
      row.append(detail, duration);
      container.append(row);
    });
  }

  /* تصدير البيانات واستيرادها بعد التحقق */
  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }
  function escapeAttribute(value) {
    return escapeHTML(value);
  }

  $("#exportButton").addEventListener("click", () => {
    const file = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = `skyscraper-backup-${todayKey}.json`;
    link.click();
    const objectUrl = link.href;
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    showToast("Your Skyscraper backup has been exported.");
  });
  $("#importButton").addEventListener("click", () => $("#importFile").click());
  $("#importFile").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const imported = sanitizeData(JSON.parse(await file.text()));
      if (!window.confirm("Import this backup and replace the data currently saved on this device? A backup of your current data will be kept.")) return;
      try {
        localStorage.setItem(BACKUP_KEY, JSON.stringify(data));
      } catch (error) {
        console.error("Skyscraper could not create a pre-import backup:", error);
        showToast("Import cancelled because Skyscraper could not back up your current data.", true);
        return;
      }
      const previous = data;
      data = imported;
      if (!persist(false)) {
        data = previous;
        showToast("Import failed because the new data could not be saved.", true);
        return;
      }
      selectedMoodDate = todayKey;
      calendarMonth = new Date();
      calendarMonth.setDate(1);
      applyTheme();
      renderAll();
      showToast("Backup imported successfully. Your previous data is backed up.");
    } catch (error) {
      console.warn("Skyscraper rejected an import file:", error);
      showToast(error instanceof SyntaxError ? "That file is not valid JSON." : error.message || "That backup file is not valid.", true);
    }
  });

  /* بدء الواجهة باستعادة إعدادات الجلسة السابقة */
  applyTheme();
  $("#focusMinutes").value = data.settings.focusMinutes;
  $("#breakMinutes").value = data.settings.breakMinutes;
  $("#longBreakMinutes").value = data.settings.longBreakMinutes;
  $("#customMinutes").value = data.settings.customMinutes;
  if (data.timer.running) {
    const elapsed = getTimerElapsed();
    if (data.timer.mode === "custom" && elapsed >= timerTargetMs()) {
      data.timer.elapsedMs = timerTargetMs();
      data.timer.running = false;
      data.timer.startedAt = null;
      upsertStudySession(data.timer.elapsedMs);
      persist();
      showToast("Your custom timer finished while you were away.");
    } else if (data.timer.mode === "pomodoro" && elapsed >= timerTargetMs()) {
      processTimer();
      showToast("Your timer caught up while you were away.");
    }
  }
  renderAll();
})();
