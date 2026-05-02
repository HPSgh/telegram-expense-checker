# 📊 Telegram OCR Expense Tracker

> A personal finance automation system that reads Thai bank payment slips via OCR, parses transaction data, and logs structured records into a relational Google Sheets financial engine — all through a Telegram bot interface.

**Author:** [Htoo Pyae Shan](https://github.com/HPSgh) · [LinkedIn](https://linkedin.com/in/htoopyaeshan) · [Portfolio](https://hpsgh.github.io)

---

## 🧭 Overview

This project was built to solve a real personal problem: manually logging daily expenses from Thai bank slips (KBank, Bangkok Bank) into a spreadsheet is tedious and error-prone. Instead of a generic budgeting app, this is a fully custom-built financial ecosystem designed around my own workflow.

The system consists of three integrated layers:

```
📱 Telegram Bot  ──►  ⚙️ Google Apps Script  ──►  📊 Google Sheets
   (Input UI)            (OCR + Logic Engine)        (Relational Database)
```

---

## ✨ Features

### Core Functionality
- **OCR Slip Reading** — Send a photo of a KBank or Bangkok Bank payment slip; the bot extracts the date, amount, bank, and memo automatically via Google Drive OCR
- **Smart Date Parsing** — Handles English short-year format (`23 Feb 26`) and Thai Buddhist Era dates (`26 ก.พ. 68`)
- **Manual Entry via Text** — Log transactions without a slip using a simple command syntax
- **IN / OUT Type Support** — Distinguish income and expenses with a `+` prefix
- **Split Transaction Flow** — Automatically detect and split a single slip into multiple categorized rows (e.g. a shared dinner)
- **Category Filtering** — Inline keyboard buttons filtered by transaction type (IN-only, OUT-only, or both)
- **Description Confirmation** — Review and optionally override the extracted slip note before saving
- **Custom Date for Text Entry** — Backdate manual entries with a date token at the end of the command

### Architecture Highlights
- **PropertiesService Session Store** — Full transaction state stored server-side; Telegram callbacks carry only a short session key, completely bypassing the 64-byte `callback_data` limit
- **Relational Sheet Structure** — Data Entry tab feeds Pivot Tables, SUMIFS formulas, and Net Flow calculations across multiple analytics tabs
- **Stale Session Cleanup** — Scheduled maintenance function clears abandoned sessions older than 1 hour

---

## 🏗️ System Architecture

```
User sends photo/text
        │
        ▼
Telegram Webhook (doPost)
        │
        ├─── Photo ──► Google Drive OCR ──► Extract: amount, date, bank, note
        │                                          │
        │                              ┌───────────┴───────────┐
        │                          Split note?            Normal note
        │                              │                       │
        │                     Auto-parse splits          Ask Category (filtered)
        │                              │                       │
        │                     Ask Category per split    Ask Description
        │                              │                       │
        └─── Text ──► Parse command    └───────────┬───────────┘
                           │                       │
                    PropertiesService         saveToSheet()
                    (session store)                │
                                          Google Sheets
                                          Data Entry Tab
                                                │
                                    ┌───────────┼───────────┐
                               Expense      Net Flow     Loan
                               Report       (B / K)     Tracker
```

---

## 🚀 Setup Guide

### Prerequisites
- A Google Account
- A Telegram account
- Basic familiarity with Google Apps Script

### Step 1 — Create a Telegram Bot
1. Open Telegram and search for `@BotFather`
2. Send `/newbot` and follow the prompts
3. Copy the **Bot Token** you receive

### Step 2 — Set Up Google Sheets
1. Open the [Google Sheets Template](https://docs.google.com/spreadsheets/d/178zoPWGwCf1HtqFFfHpcZdKsoc5OSdK8E71CsDD8efc/copy) ← click to copy to your Drive
2. Note the **Spreadsheet ID** from the URL: `spreadsheets/d/YOUR_SPREADSHEET_ID/edit`

### Step 3 — Set Up Google Apps Script
1. In your copied Sheet, go to **Extensions → Apps Script**
2. Delete any existing code and paste the contents of `Code.gs` from this repository
3. Replace the placeholder token:
   ```javascript
   var TOKEN = "YOUR_TELEGRAM_BOT_TOKEN_HERE";
   ```
4. Go to **Services** (left sidebar `+`) → Add **Drive API v2** → Click Add

### Step 4 — Deploy as Web App
1. Click **Deploy → New deployment**
2. Select type: **Web app**
3. Set **Execute as:** Me
4. Set **Who has access:** Anyone
5. Click **Deploy** and copy the **Web App URL**

### Step 5 — Register the Webhook
Paste this URL in your browser (replace with your values):
```
https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook?url=<YOUR_WEB_APP_URL>
```
You should receive `{"ok":true,"result":true}`.

### Step 6 — Set Up Session Cleanup (Optional but Recommended)
1. In Apps Script, go to **Triggers** (clock icon)
2. Add trigger → Function: `cleanupStaleSessions` → Time-driven → Day timer

---

## 📖 Usage Guide

### Sending a Slip
Simply send a photo of your bank payment slip to the bot. It will:
1. Read and confirm the extracted data
2. Ask you to select a category
3. Ask you to confirm or override the description
4. Save to the sheet automatically

### Manual Text Entry

| Command | Result |
|---|---|
| `250 Lunch` | ฿250 OUT, Bangkok Bank, note: Lunch |
| `250 Lunch k` | ฿250 OUT, Kasikorn, note: Lunch |
| `+2000 Salary` | ฿2000 IN, Bangkok Bank, note: Salary |
| `+4500 k` | ฿4500 IN, Kasikorn |
| `250 Lunch 28Feb` | ฿250 OUT, backdated to 28 Feb |
| `250 Lunch 28/02 k` | ฿250 OUT, Kasikorn, backdated to 28 Feb |

**Syntax:** `[+]amount [note] [date] [bank]`
- Prefix `+` = IN transaction, no prefix = OUT
- Date formats: `28Feb` `1Mar` `28/02` `28/02/26`
- Bank: `k` or `kasikorn` = Kasikorn, default = Bangkok Bank

### Split Transactions
Write the breakdown directly in your bank's Memo/Note field before making the transfer:
```
50 dinner/50 Julie's dinner/50 treat to Fin
```
The bot detects the pattern and prompts you to select a category for each portion separately. Each portion is saved as its own row in the sheet.

Alternatively, if you're in a hurry, type `split` in the Memo field. The bot will then ask you to type the breakdown after you send the slip.

---

## 🗂️ Sheet Structure

| Column | Content | Source |
|---|---|---|
| B | Month (YYYY-MM) | Formula (auto) |
| C | Date | Bot |
| D | Account (Kasikorn / Bangkok) | Bot |
| E | Type (IN / OUT) | Bot |
| F | Description | Bot |
| G | Category | Bot |
| H | Amount Entry (raw number) | Bot |
| I | Amount (formatted ฿) | Formula (auto) |

### Category Reference

**OUT only:** Food · Transportation · Bills · Shopping · Accomodation · Loan Out · Temp Out · Transfer Out · Others

**IN only:** Salary · Home Deposit · Monthly Allowence · Loan In · Temp In · Transfer In · Profit

**Both:** Set/Adjust *(special category for balance corrections)*

---

## ⚠️ Known Limitations

1. **Telegram photo batch limit** — Telegram processes each photo as a separate message; sending 4–5 slips at once can occasionally cause OCR read failures on some images due to rapid sequential API calls
2. **OCR reliability** — Accuracy depends on image quality and slip layout; slips with watermarks, low contrast, or non-standard layouts may be misread
3. **Strict memo syntax for splits** — The split detection requires the `amount description` format per segment; free-form notes won't be auto-detected as splits
4. **No undo functionality** — Once a transaction is recorded via the bot, it cannot be reversed through Telegram; corrections must be made directly in the sheet
5. **No in-bot sheet view** — There is no way to query balances or review recent entries from within Telegram; the sheet must be opened separately
6. **No in-bot configuration** — Categories, bank names, and other settings must be edited directly in the script code; there is no settings interface

---

## 🔮 Intended Future Improvements

| # | Improvement | Addresses |
|---|---|---|
| 1 | Parallel OCR processing using batch Drive API calls to handle multiple slips reliably | Limitation 1 & 2 |
| 2 | AI-assisted OCR fallback (vision model) for slips that fail standard text extraction | Limitation 2 |
| 3 | Natural language input parsing — eliminate strict syntax requirements for manual entry | Limitation 3 |
| 4 | Undo last entry command (`/undo`) that deletes the most recently written row | Limitation 4 |
| 5 | In-bot balance query (`/balance`, `/summary`) pulling live data from the sheet | Limitation 5 |
| 6 | In-bot settings panel for managing categories, bank aliases, and defaults without touching code | Limitation 6 |

---

## 🛠️ Tech Stack

| Technology | Role |
|---|---|
| Google Apps Script | Backend logic, webhook handler, OCR orchestration |
| Telegram Bot API | User interface and interaction layer |
| Google Drive API v2 | Image upload and OCR processing |
| Google Sheets | Relational data storage and analytics |
| PropertiesService | Server-side session management |

---

## 📄 License

This project is open source under the [MIT License](LICENSE).

---

*Built as a personal productivity project by [Htoo Pyae Shan](https://github.com/HPSgh) — Final-year Software Engineering student at Mae Fah Luang University & Google-certified Data Analyst.*
