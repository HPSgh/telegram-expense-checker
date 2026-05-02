// ============================================================
// TELEGRAM OCR EXPENSE TRACKER — v7.3
// Changes from v7.2:
//   - Fix: slip note "25 testOne/25 testTwo" now auto-detected as split (no "split" keyword needed)
//   - Fix: date in text commands via end-of-command token: 28Feb, 1Mar, 28/02, 28/02/26
//   - Fix: auto-capitalize first letter of all descriptions before saving
//   - Fix: saveToSheet scans column C for first empty row (immune to dropdown phantom rows)
// ============================================================


// ============================================================
// CONFIGURATION
// ============================================================

var TOKEN      = "YOUR_TELEGRAM_TOKEN_HERE";
var SHEET_NAME = "YOUR_GOOGLESHEET_FILE'S_SHEET_NAME";

// Category lists — order determines button layout
var CATEGORIES_OUT = [
  "Food", "Transportation", "Bills", "Shopping", "Accomodation",
  "Loan Out", "Temp Out", "Transfer Out", "Others"
];
var CATEGORIES_IN = [
  "Salary", "Home Deposit", "Monthly Allowence", "Loan In",
  "Temp In", "Transfer In", "Profit"
];
var CATEGORIES_BOTH = ["Set/Adjust"]; // neutral, available for both types

// Master index — category buttons pass the index, not the name, avoiding slash issues in callback_data
var ALL_CATEGORIES = CATEGORIES_OUT.concat(CATEGORIES_IN).concat(CATEGORIES_BOTH);

// Split trigger keyword (detected in slip Memo/Note field)
var SPLIT_KEYWORD = "split";


// ============================================================
// ENTRY POINT
// ============================================================

function doPost(e) {
  var chatId;
  try {
    var data = JSON.parse(e.postData.contents);

    if (data.callback_query) {
      handleCallback(data.callback_query);
      return;
    }

    if (!data.message) return;
    chatId = data.message.chat.id;

    if (data.message.photo) {
      processSlip(data.message.photo[data.message.photo.length - 1].file_id, chatId);
    } else if (data.message.text) {
      processText(data.message.text, chatId);
    }

  } catch (err) {
    if (chatId) sendText(chatId, "⚠️ Error: " + err.toString());
  }
}


// ============================================================
// SLIP PROCESSING — always OUT
// ============================================================

function processSlip(fileId, chatId) {
  sendText(chatId, "🔍 Reading slip...");

  var fileRes  = UrlFetchApp.fetch("https://api.telegram.org/bot" + TOKEN + "/getFile?file_id=" + fileId);
  var filePath = JSON.parse(fileRes.getContentText()).result.file_path;
  var blob     = UrlFetchApp.fetch("https://api.telegram.org/file/bot" + TOKEN + "/" + filePath).getBlob();

  var tempFile = Drive.Files.insert({ title: "slip_ocr", mimeType: "image/jpeg" }, blob, { ocr: true, ocrLanguage: "th" });
  var fullText = DocumentApp.openById(tempFile.id).getBody().getText();
  Drive.Files.remove(tempFile.id);

  var bank   = detectBank(fullText);
  var amount = extractAmount(fullText);
  var date   = extractDate(fullText);
  var note   = extractNote(fullText);

  // ── Split flow ──
  // Case A: note is "split" keyword → prompt user to type breakdown
  // Case B: note already IS the breakdown ("25 dinner/25 grocery") → parse directly
  var isSplitKeyword = note.toLowerCase().trim() === SPLIT_KEYWORD;
  var isSplitInline  = !isSplitKeyword && isSplitFormat(note);

  if (isSplitKeyword) {
    var sessionId = generateSessionId();
    storeSession(sessionId, {
      type:   "OUT",
      bank:   bank,
      date:   date.getTime(),
      total:  amount,
      chatId: chatId,
      flow:   "split_await_breakdown"
    });
    PropertiesService.getScriptProperties().setProperty("pending_" + chatId, sessionId);
    sendText(chatId,
      "🔀 *Split transaction detected*\n"
      + "🏦 Bank: " + bank + " | 💰 Total: ฿" + amount + "\n\n"
      + "Type your split breakdown:\n"
      + "`50 dinner / 50 Julie's dinner / 50 treat to Fin`"
    );
    return;
  }

  if (isSplitInline) {
    // Note already contains the full breakdown — parse and start category prompts directly
    var sessionId = generateSessionId();
    var baseSession = {
      type:   "OUT",
      bank:   bank,
      date:   date.getTime(),
      total:  amount,
      chatId: chatId
    };
    // Normalize: replace any "/" without spaces around it
    var normalizedNote = note.replace(/\s*\/\s*/g, " / ");
    handleSplitBreakdown(normalizedNote, sessionId, Object.assign(baseSession, { flow: "split_await_breakdown" }), chatId, true);
    return;
  }

  // ── Normal flow ──
  var sessionId = generateSessionId();
  storeSession(sessionId, {
    type:   "OUT",
    amount: amount,
    bank:   bank,
    note:   note,
    date:   date.getTime(),
    chatId: chatId
  });

  askCategory(chatId, amount, bank, note, sessionId, "OUT");
}


// ============================================================
// TEXT COMMAND HANDLER
// ============================================================

function processText(text, chatId) {
  var props = PropertiesService.getScriptProperties();

  // ── Check for pending session (split breakdown or description override) ──
  var pendingSessionId = props.getProperty("pending_" + chatId);
  if (pendingSessionId) {
    var session = getSession(pendingSessionId);
    if (session) {

      // Awaiting split breakdown
      if (session.flow === "split_await_breakdown") {
        handleSplitBreakdown(text.trim(), pendingSessionId, session, chatId);
        return;
      }

      // Awaiting custom description
      if (session.flow === "desc_type") {
        props.deleteProperty("pending_" + chatId);
        finalizeTransaction(session, text.trim(), chatId, null, pendingSessionId);
        return;
      }

      // Awaiting custom description for a split portion
      if (session.flow === "split_desc_type") {
        props.deleteProperty("pending_" + chatId);
        var idx = session.currentSplitIndex;
        session.splits[idx].description = text.trim();
        session.flow = "split_category";
        storeSession(pendingSessionId, session);
        askSplitCategory(chatId, session, pendingSessionId);
        return;
      }
    }
  }

  // ── Guard: only process valid command syntax ──
  // A valid command MUST start with a digit (OUT) or + followed by a digit (IN).
  // This prevents any sentence, question, or unrelated text from being recorded.
  if (!/^\+?\d/.test(text.trim())) {
    sendText(chatId,
      "ℹ️ I only record transactions.\n\n"
      + "*OUT:* `250 Lunch` or `250 Lunch 28Feb` or `250 Lunch 28/02 k`\n"
      + "*IN:*  `+2000 Salary` or `+2000 Salary 1Mar k`\n\n"
      + "Order: `amount note [date] [bank]`\n"
      + "_(bank: `k` = Kasikorn, default = Bangkok)_"
    );
    return;
  }

  // ── Parse command ──
  // Full syntax: "amount [note] [date] [bank]"
  // Date formats (optional, second-to-last if bank present, or last):
  //   28Feb  1Mar  28/02  28/02/26
  // Bank tokens (optional, always last):
  //   k  b  kas  bkk  kasikorn  bangkok
  // Examples:
  //   "250 Lunch"          → OUT, Bangkok, note=Lunch, today
  //   "250 Lunch k"        → OUT, Kasikorn, note=Lunch, today
  //   "250 Lunch 28Feb"    → OUT, Bangkok, note=Lunch, 28 Feb this year
  //   "250 Lunch 28Feb k"  → OUT, Kasikorn, note=Lunch, 28 Feb this year
  //   "250 Lunch 28/02 k"  → OUT, Kasikorn, note=Lunch, 28 Feb this year
  //   "+4500 k"            → IN, Kasikorn, note=Income, today

  var isIn   = text.trim().startsWith("+");
  var clean  = text.trim().replace(/^\+/, "");
  var tokens = clean.split(/\s+/);
  var amount = tokens[0];
  var type   = isIn ? "IN" : "OUT";
  var rest   = tokens.slice(1);

  var BANK_TOKENS = ["k", "b", "kas", "bkk", "kasikorn", "bangkok"];
  var bank       = "Bangkok";
  var customDate = null;

  // Step 1: extract bank token (last)
  if (rest.length > 0 && BANK_TOKENS.indexOf(rest[rest.length - 1].toLowerCase()) !== -1) {
    bank = rest[rest.length - 1].toLowerCase().startsWith("k") ? "Kasikorn" : "Bangkok";
    rest = rest.slice(0, -1);
  }

  // Step 2: extract date token (now last, if it matches a date pattern)
  if (rest.length > 0) {
    var parsedDate = parseDateToken(rest[rest.length - 1]);
    if (parsedDate) {
      customDate = parsedDate;
      rest = rest.slice(0, -1);
    }
  }

  // Step 3: remaining tokens = note
  var note = rest.length > 0 ? rest.join(" ") : (isIn ? "Income" : "Expense");

  var sessionId = generateSessionId();
  storeSession(sessionId, {
    type:   type,
    amount: amount,
    bank:   bank,
    note:   note,
    date:   (customDate || new Date()).getTime(),
    chatId: chatId
  });

  askCategory(chatId, amount, bank, note, sessionId, type);
}


// ============================================================
// STEP 1 — ASK CATEGORY (filtered by type)
// callback: "cat|<sessionId>|<Category>"
// ============================================================

function askCategory(chatId, amount, bank, note, sessionId, type) {
  var categories = buildCategoryList(type);

  var msg = "📋 *New " + type + " Transaction*\n"
          + "💰 Amount: ฿" + amount + "\n"
          + "🏦 Bank: " + bank + "\n"
          + "📝 Note: `" + note + "`\n\n"
          + "Select a category:";

  var buttons = [];
  for (var i = 0; i < categories.length; i += 2) {
    var row = categories.slice(i, i + 2).map(function(cat) {
      var idx = ALL_CATEGORIES.indexOf(cat);
      return { text: cat, callback_data: "cat|" + sessionId + "|" + idx };
    });
    buttons.push(row);
  }

  sendInlineKeyboard(chatId, msg, buttons);
}

function buildCategoryList(type) {
  if (type === "IN")  return CATEGORIES_IN.concat(CATEGORIES_BOTH);
  if (type === "OUT") return CATEGORIES_OUT.concat(CATEGORIES_BOTH);
  return CATEGORIES_OUT.concat(CATEGORIES_IN).concat(CATEGORIES_BOTH);
}

// Resolve a category index back to its name
function getCategoryByIndex(idx) {
  return ALL_CATEGORIES[parseInt(idx)] || "Others";
}


// ============================================================
// STEP 2 — CONFIRM DESCRIPTION
// callback: "desc|<sessionId>|keep" or "desc|<sessionId>|type"
// ============================================================

function askDescription(chatId, sessionId, note) {
  var msg = "📝 *Confirm Description*\n"
          + "Slip note: `" + note + "`\n\n"
          + "What should be logged?";

  var buttons = [
    [{ text: '✅ Keep: "' + note + '"', callback_data: "desc|" + sessionId + "|keep" }],
    [{ text: "✏️ Type my own",          callback_data: "desc|" + sessionId + "|type" }]
  ];

  sendInlineKeyboard(chatId, msg, buttons);
}


// ============================================================
// SPLIT FLOW
// ============================================================

/**
 * Detect if a note string is already a split breakdown.
 * Pattern: "25 something / 25 something" — starts with a number on each segment.
 * A simple "/" in a normal note (without leading amount) won't match.
 */
function isSplitFormat(note) {
  var segments = note.split("/");
  if (segments.length < 2) return false;
  return segments.every(function(s) {
    return /^\s*\d+(\.\d+)?\s+\S/.test(s);
  });
}

/**
 * Parse split breakdown text, validate totals, begin per-split category prompts.
 * inlineMode = true means called directly from processSlip (note already is breakdown).
 * inlineMode = false means called from processText (user typed breakdown in response to prompt).
 */
function handleSplitBreakdown(text, sessionId, session, chatId, inlineMode) {
  var portions = text.split("/").map(function(s) { return s.trim(); }).filter(Boolean);

  if (portions.length < 2) {
    sendText(chatId, "⚠️ Please provide at least 2 splits, separated by `/`\nExample: `50 dinner / 50 Julie's dinner`");
    return;
  }

  // Parse each portion: "50 dinner" → { amount: 50, description: "dinner" }
  var splits = [];
  var parseError = false;
  portions.forEach(function(p) {
    var m = p.match(/^(\d+(?:\.\d+)?)\s+(.+)$/);
    if (m) {
      splits.push({ amount: parseFloat(m[1]), description: m[2].trim(), category: null });
    } else {
      parseError = true;
    }
  });

  if (parseError) {
    sendText(chatId, "⚠️ Couldn't parse one of your splits. Use format:\n`amount description / amount description`\nExample: `50 dinner / 50 Julie's dinner / 50 treat to Fin`");
    return;
  }

  // Validate totals
  var splitTotal = splits.reduce(function(sum, s) { return sum + s.amount; }, 0);
  var slipTotal  = parseFloat(session.total);
  if (Math.abs(splitTotal - slipTotal) > 0.01) {
    sendText(chatId,
      "⚠️ Your splits total ฿" + splitTotal.toFixed(2) + " but the slip total is ฿" + slipTotal.toFixed(2) + ".\n"
      + "Please retype your breakdown:"
    );
    return;
  }

  // Store splits in session and begin category prompts
  PropertiesService.getScriptProperties().deleteProperty("pending_" + chatId);
  session.flow               = "split_category";
  session.splits             = splits;
  session.currentSplitIndex  = 0;
  storeSession(sessionId, session);

  askSplitCategory(chatId, session, sessionId);
}

/**
 * Ask category for the current split portion.
 * callback: "scat|<sessionId>|<Category>"
 */
function askSplitCategory(chatId, session, sessionId) {
  var idx      = session.currentSplitIndex;
  var split    = session.splits[idx];
  var total    = session.splits.length;
  var categories = buildCategoryList("OUT"); // slips are always OUT

  var msg = "📂 *Split " + (idx + 1) + " of " + total + "*\n"
          + "💰 ฿" + split.amount + "  |  📝 " + split.description + "\n\n"
          + "Select a category:";

  var buttons = [];
  for (var i = 0; i < categories.length; i += 2) {
    var row = categories.slice(i, i + 2).map(function(cat) {
      var idx = ALL_CATEGORIES.indexOf(cat);
      return { text: cat, callback_data: "scat|" + sessionId + "|" + idx };
    });
    buttons.push(row);
  }

  sendInlineKeyboard(chatId, msg, buttons);
}


// ============================================================
// CALLBACK HANDLER
// ============================================================

function handleCallback(query) {
  var chatId    = query.message.chat.id;
  var messageId = query.message.message_id;
  var parts     = query.data.split("|");
  var action    = parts[0];

  // ── Category selected (normal flow) ──
  if (action === "cat") {
    var sessionId = parts[1];
    var category  = getCategoryByIndex(parts[2]);
    var session   = getSession(sessionId);

    if (!session) { editMessage(chatId, messageId, "⚠️ Session expired. Please resend the slip."); return; }

    session.category = category;
    storeSession(sessionId, session);
    editMessage(chatId, messageId, "📂 Category *" + category + "* selected ✓");
    askDescription(chatId, sessionId, session.note);

  // ── Description choice (normal flow) ──
  } else if (action === "desc") {
    var sessionId = parts[1];
    var choice    = parts[2];
    var session   = getSession(sessionId);

    if (!session) { editMessage(chatId, messageId, "⚠️ Session expired. Please resend the slip."); return; }

    if (choice === "keep") {
      finalizeTransaction(session, session.note, chatId, messageId, sessionId);
    } else if (choice === "type") {
      session.flow = "desc_type";
      storeSession(sessionId, session);
      PropertiesService.getScriptProperties().setProperty("pending_" + chatId, sessionId);
      editMessage(chatId, messageId, "✏️ Type your description now:");
    }

  // ── Category selected (split flow) ──
  } else if (action === "scat") {
    var sessionId = parts[1];
    var category  = getCategoryByIndex(parts[2]);
    var session   = getSession(sessionId);

    if (!session) { editMessage(chatId, messageId, "⚠️ Session expired. Please resend the slip."); return; }

    var idx = session.currentSplitIndex;
    session.splits[idx].category = category;
    editMessage(chatId, messageId, "📂 *" + session.splits[idx].description + "* → " + category + " ✓");

    // Move to next split or finalize
    session.currentSplitIndex++;
    if (session.currentSplitIndex < session.splits.length) {
      storeSession(sessionId, session);
      askSplitCategory(chatId, session, sessionId);
    } else {
      // All splits categorized — save all rows
      finalizeSplitTransaction(session, chatId, sessionId);
    }
  }
}


// ============================================================
// FINALIZE — normal transaction
// ============================================================

function finalizeTransaction(session, description, chatId, messageId, sessionId) {
  saveToSheet(session.amount, session.bank, session.type, session.category, description, new Date(session.date));
  deleteSession(sessionId);

  var confirmText = "✅ *Recorded*\n"
                  + "💰 ฿" + session.amount + "  (" + session.bank + ")  " + session.type + "\n"
                  + "📂 " + session.category + "\n"
                  + "📝 " + description + "\n"
                  + "📅 " + formatDate(new Date(session.date));

  if (messageId) { editMessage(chatId, messageId, confirmText); }
  else           { sendText(chatId, confirmText); }
}


// ============================================================
// FINALIZE — split transaction (multiple rows)
// ============================================================

function finalizeSplitTransaction(session, chatId, sessionId) {
  var date = new Date(session.date);
  session.splits.forEach(function(split) {
    saveToSheet(split.amount, session.bank, "OUT", split.category, split.description, date);
  });
  deleteSession(sessionId);

  var summary = "✅ *Split Recorded — " + session.splits.length + " rows*\n"
              + "🏦 " + session.bank + "  |  📅 " + formatDate(date) + "\n\n";
  session.splits.forEach(function(split, i) {
    summary += (i + 1) + ". ฿" + split.amount + "  " + split.category + "  — " + split.description + "\n";
  });

  sendText(chatId, summary);
}


// ============================================================
// SHEET OPERATIONS
// Columns C–H: Date | Account | Type | Description | Category | Amount
// ============================================================

function saveToSheet(amount, bank, type, category, description, dateObj) {
  var ss   = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);

  // Scan column C (Date) from the bottom to find the first truly non-empty cell.
  // This avoids getLastRow() which counts rows with dropdown formatting as occupied.
  var colC   = ss.getRange("C:C").getValues();
  var nextRow = 2; // start from row 2 (row 1 = header)
  for (var i = colC.length - 1; i >= 1; i--) {
    if (colC[i][0] !== "" && colC[i][0] !== null) {
      nextRow = i + 2; // i is 0-indexed; +1 for 1-based, +1 for next empty row
      break;
    }
  }

  ss.getRange(nextRow, 3, 1, 6).setValues([
    [dateObj || new Date(), bank, type, capitalizeFirst(description) || "Bank Transfer", category, parseFloat(amount)]
  ]);
}


// ============================================================
// EXTRACTION HELPERS
// ============================================================

function detectBank(text) {
  if (/กสิกร|K\+|KBank|KBANK|Kasikorn/i.test(text)) return "Kasikorn";
  if (/กรุงเทพ|Bangkok Bank|BBL/i.test(text))        return "Bangkok";
  return "Unknown";
}

function extractAmount(text) {
  var m = text.match(/(\d{1,3}(?:,\d{3})*\.\d{2})/);
  return m ? m[1].replace(/,/g, "") : "0";
}

function extractNote(text) {
  var m = text.match(/(?:Memo|Note|บันทึก)[:\s]+([^\n\r]+)/i);
  return (m && m[1].trim()) ? m[1].trim() : "Bank Transfer";
}

function extractDate(text) {
  // English short year: "23 Feb 26" or "27 Feb 26, 18:34"
  var engMatch = text.match(/(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+(\d{2,4})/i);
  if (engMatch) {
    var year = parseInt(engMatch[3]);
    if (year < 100) year += 2000;
    var parsed = new Date(engMatch[1] + " " + engMatch[2] + " " + year);
    if (!isNaN(parsed.getTime())) return parsed;
  }

  // Thai Buddhist Era: "26 ก.พ. 68"
  var thaiMap = {
    "ม.ค.": "Jan", "ก.พ.": "Feb", "มี.ค.": "Mar", "เม.ย.": "Apr",
    "พ.ค.": "May", "มิ.ย.": "Jun", "ก.ค.":  "Jul", "ส.ค.":  "Aug",
    "ก.ย.": "Sep", "ต.ค.": "Oct", "พ.ย.":  "Nov", "ธ.ค.":  "Dec"
  };
  var thaiMatch = text.match(/(\d{1,2})\s*(ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.)\s*(\d{2,4})/);
  if (thaiMatch) {
    var beYear = parseInt(thaiMatch[3]);
    var ceYear = beYear < 100 ? (beYear + 1957) : (beYear - 543);
    var parsed = new Date(thaiMatch[1] + " " + (thaiMap[thaiMatch[2]] || "Jan") + " " + ceYear);
    if (!isNaN(parsed.getTime())) return parsed;
  }

  return new Date();
}


/**
 * Parse a single token as a date. Supports:
 *   "28Feb"  "1Mar"  "28/02"  "28/02/26"
 * Returns a Date object or null if not a date token.
 */
function parseDateToken(token) {
  var MONTHS = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };

  // Format: 28Feb, 1Mar, 05Jan (day + 3-letter month)
  var m1 = token.match(/^(\d{1,2})(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/i);
  if (m1) {
    var year = new Date().getFullYear();
    var d = new Date(year, MONTHS[m1[2].toLowerCase()], parseInt(m1[1]));
    if (!isNaN(d.getTime())) return d;
  }

  // Format: 28/02  or  28/02/26  (day/month or day/month/year)
  var m2 = token.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m2) {
    var year = m2[3] ? parseInt(m2[3]) : new Date().getFullYear();
    if (year < 100) year += 2000;
    var d = new Date(year, parseInt(m2[2]) - 1, parseInt(m2[1]));
    if (!isNaN(d.getTime())) return d;
  }

  return null;
}

/**
 * Capitalize the first letter of a string.
 * "dinner" → "Dinner", "DINNER" → "DINNER" (unchanged if already upper)
 */
function capitalizeFirst(str) {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
}
// ============================================================

function generateSessionId() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function storeSession(sessionId, data) {
  PropertiesService.getScriptProperties().setProperty("sess_" + sessionId, JSON.stringify(data));
}

function getSession(sessionId) {
  var raw = PropertiesService.getScriptProperties().getProperty("sess_" + sessionId);
  return raw ? JSON.parse(raw) : null;
}

function deleteSession(sessionId) {
  PropertiesService.getScriptProperties().deleteProperty("sess_" + sessionId);
}

/**
 * Run manually or on a daily time trigger to clear abandoned sessions older than 1 hour.
 */
function cleanupStaleSessions() {
  var props     = PropertiesService.getScriptProperties().getProperties();
  var oneHourMs = 60 * 60 * 1000;
  var now       = Date.now();
  Object.keys(props).forEach(function(key) {
    if (key.startsWith("sess_")) {
      try {
        var s = JSON.parse(props[key]);
        if (now - (s.date || 0) > oneHourMs) PropertiesService.getScriptProperties().deleteProperty(key);
      } catch(e) {
        PropertiesService.getScriptProperties().deleteProperty(key);
      }
    }
  });
}


// ============================================================
// UTILITY
// ============================================================

function formatDate(d) {
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}


// ============================================================
// TELEGRAM API HELPERS
// ============================================================

function sendText(chatId, text) {
  UrlFetchApp.fetch("https://api.telegram.org/bot" + TOKEN + "/sendMessage", {
    method: "post", contentType: "application/json",
    payload: JSON.stringify({ chat_id: chatId, text: text, parse_mode: "Markdown" })
  });
}

function sendInlineKeyboard(chatId, text, buttons) {
  UrlFetchApp.fetch("https://api.telegram.org/bot" + TOKEN + "/sendMessage", {
    method: "post", contentType: "application/json",
    payload: JSON.stringify({
      chat_id: chatId, text: text, parse_mode: "Markdown",
      reply_markup: { inline_keyboard: buttons }
    })
  });
}

function editMessage(chatId, messageId, text) {
  UrlFetchApp.fetch("https://api.telegram.org/bot" + TOKEN + "/editMessageText", {
    method: "post", contentType: "application/json",
    payload: JSON.stringify({
      chat_id: chatId, message_id: messageId, text: text, parse_mode: "Markdown"
    })
  });
}
