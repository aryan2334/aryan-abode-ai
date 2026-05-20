// =============================================
// Aryan Abode AI - WhatsApp Backend Server
// =============================================

// Load all required packages
const express = require("express");
const axios = require("axios");
const dotenv = require("dotenv");
const bodyParser = require("body-parser");
const cors = require("cors");
const fs = require("fs");         // built-in Node.js — reads & writes files
const path = require("path");     // built-in Node.js — builds safe file paths
const FormData = require("form-data"); // for uploading media files to WhatsApp

// Load environment variables from .env file
dotenv.config();

// Create the Express app
const app = express();

// =============================================
// Middleware Setup
// =============================================

// Allow cross-origin requests (useful when testing from frontend or Postman)
app.use(cors());

// Parse incoming JSON request bodies
app.use(bodyParser.json());

// =============================================
// Read Environment Variables
// =============================================

const PORT             = process.env.PORT || 3000;
const WHATSAPP_TOKEN   = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID  = process.env.PHONE_NUMBER_ID;
const VERIFY_TOKEN     = process.env.VERIFY_TOKEN;
const ADMIN_PHONE_NUMBER = process.env.ADMIN_PHONE_NUMBER; // owner's WhatsApp number for hot lead alerts

// Warn immediately at startup if any critical variable is missing
console.log("\n🔍 Checking environment variables...");
if (!WHATSAPP_TOKEN)     console.warn("⚠️  WHATSAPP_TOKEN is empty — messages will fail with 401");
if (!PHONE_NUMBER_ID)    console.warn("⚠️  PHONE_NUMBER_ID is empty — messages will fail with 100");
if (!VERIFY_TOKEN)       console.warn("⚠️  VERIFY_TOKEN is empty — webhook verification will fail");
if (!ADMIN_PHONE_NUMBER) console.warn("⚠️  ADMIN_PHONE_NUMBER is empty — hot lead alerts will be skipped");
if (WHATSAPP_TOKEN && PHONE_NUMBER_ID && VERIFY_TOKEN) console.log("✅ All environment variables loaded!\n");

// =============================================
// In-Memory Session Store
// =============================================
// Tracks per-user conversation state by phone number.
// State is lost when the server restarts (that's fine for now).
// Example: { "919346712529": { state: "awaiting_site_visit_details" } }
const userSessions = {};

// Set of already-processed WhatsApp message IDs.
// Prevents duplicate processing when Meta re-sends the same webhook event.
const processedMessages = new Set();

// =============================================
// GET Route: Health Check
// =============================================

// Visit http://localhost:3000/ to check if server is running
app.get("/", (req, res) => {
  console.log("✅ Health check ping received");
  res.send("Aryan Abode AI Running 🚀");
});

// =============================================
// POST Route: Send WhatsApp Message
// =============================================

// Send a request to this route to deliver a WhatsApp message
// Expected body: { "number": "91XXXXXXXXXX", "message": "Hello!" }
app.post("/send-message", async (req, res) => {

  // ------------------------------------------
  // Step 1: Log the raw incoming request body
  // ------------------------------------------
  console.log("\n──────────────────────────────────────");
  console.log("📥 Incoming request to /send-message");
  console.log("📦 Raw request body:", JSON.stringify(req.body, null, 2));

  // Extract number and message from the request body
  const { number, message } = req.body;

  // Validate that both fields are provided
  if (!number || !message) {
    console.error("❌ Validation failed: Missing 'number' or 'message'");
    return res.status(400).json({
      success: false,
      error: "Both 'number' and 'message' fields are required.",
    });
  }

  console.log(`� Recipient number : ${number}`);
  console.log(`💬 Message content  : ${message}`);
  console.log(`🆔 Phone Number ID  : ${PHONE_NUMBER_ID}`);
  console.log(`🔑 Token loaded     : ${WHATSAPP_TOKEN ? "YES ✅" : "NO ❌ — check your .env!"}`);

  // ------------------------------------------
  // Step 2: Build the exact Meta API payload
  // ------------------------------------------
  const url = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/messages`;

  // This is the exact payload Meta Cloud API expects for a text message
  const payload = {
    messaging_product: "whatsapp",  // always "whatsapp"
    recipient_type: "individual",   // always "individual" for 1-to-1 messages
    to: number,                     // recipient number with country code, no +
    type: "text",                   // message type
    text: {
      preview_url: false,           // set true if your message contains a URL you want previewed
      body: message,                // the actual text content
    },
  };

  console.log("\n📤 Payload being sent to Meta API:");
  console.log(JSON.stringify(payload, null, 2));
  console.log(`🌐 Meta API URL: ${url}`);

  try {
    // ------------------------------------------
    // Step 3: Send request to Meta WhatsApp API
    // ------------------------------------------
    const response = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
    });

    // ------------------------------------------
    // Step 4: Log the full Meta API response
    // ------------------------------------------
    console.log("\n✅ Meta API accepted the message!");
    console.log(`📡 HTTP Status from Meta : ${response.status} ${response.statusText}`);
    console.log("📨 Full Meta API response body:");
    console.log(JSON.stringify(response.data, null, 2));

    // The wamid is proof Meta received and queued the message for delivery
    const wamid = response.data?.messages?.[0]?.id || "N/A";
    console.log(`🪪 WhatsApp Message ID (wamid): ${wamid}`);
    console.log("──────────────────────────────────────\n");

    // IMPORTANT: A 200 + wamid means Meta ACCEPTED the message.
    // It does NOT guarantee the recipient's phone received it yet.
    // Silent delivery failures happen due to test-mode restrictions (see README).
    return res.status(200).json({
      success: true,
      message: "Message accepted by Meta. Delivery depends on test-mode restrictions.",
      wamid: wamid,
      data: response.data,
    });

  } catch (error) {

    // ------------------------------------------
    // Step 5: Log every type of error in detail
    // ------------------------------------------
    console.error("\n❌ Error while sending WhatsApp message:");

    if (error.response) {
      // Meta responded with a non-2xx status code (e.g. 400, 401, 403)
      console.error(`📡 Meta HTTP Status  : ${error.response.status} ${error.response.statusText}`);
      console.error("📋 Meta error body   :", JSON.stringify(error.response.data, null, 2));

      // Meta error codes cheat-sheet (printed to console for quick debugging)
      const metaCode = error.response.data?.error?.code;
      if (metaCode === 190)  console.error("🔑 Token is expired or invalid. Regenerate it at developers.facebook.com");
      if (metaCode === 100)  console.error("📵 Invalid parameter — check PHONE_NUMBER_ID or payload fields");
      if (metaCode === 131030) console.error("🚫 Recipient not in test whitelist — add the number in Meta Developer Portal");
      if (metaCode === 131047) console.error("⏰ 24-hour window expired — recipient must message you first, or use a template");

      console.log("──────────────────────────────────────\n");
      return res.status(error.response.status).json({
        success: false,
        error: "Meta API returned an error.",
        meta_error_code: metaCode,
        details: error.response.data,
      });

    } else if (error.request) {
      // Request left the server but Meta never replied
      console.error("🌐 No response received from Meta — check internet connection");
      console.log("──────────────────────────────────────\n");
      return res.status(503).json({
        success: false,
        error: "No response from Meta API. Check internet connection.",
      });

    } else {
      // Something broke before the request was even sent
      console.error("💥 Unexpected internal error:", error.message);
      console.log("──────────────────────────────────────\n");
      return res.status(500).json({
        success: false,
        error: "Unexpected server error.",
        details: error.message,
      });
    }
  }
});

// =============================================
// Rule-Based Reply Helpers — Aryan Abode
// =============================================
// Developer : Sri Aakruthi Constructions
// Project   : Aryan Abode
// Each function returns an exact pre-written reply.
// To update any reply, just edit the string inside that function.

function replyWelcome() {
  return `🏡 Welcome to Aryan Abode

Premium 2BHK • 2.5BHK • 3BHK apartments crafted for modern living.

📍 Strategically located near:
• Bhogapuram International Airport Corridor
• Rushikonda IT & Tech Hub
• Google Data Centre Growth Zone

💰 Launch pricing starts from ₹4500/sft*

━━━━━━━━━━━━━━

Please choose an option:

1️⃣ Price & Configurations
2️⃣ Floor Plans
3️⃣ Amenities
4️⃣ Location Advantages
5️⃣ Schedule Site Visit
6️⃣ Loan Assistance
7️⃣ Availability Status
8️⃣ Brochure PDF

━━━━━━━━━━━━━━

Reply with the number or keyword.

📞 For further assistance:
Aryan Abode Sales Team
+91 9346712529`;
}

function replyPrice() {
  return `💰 Aryan Abode Pricing & Configurations

✨ Launch pricing currently starts from ₹4500/sft*

Available configurations:

🏡 2BHK → 1200–1215 sft
🏡 2.5BHK → 1200–1350 sft
🏡 3BHK → 1515–1640 sft

⚠️ Limited premium inventory currently available.

📞 Reply with:
• Site Visit
• Floor Plans
• Loan

for personalised assistance.

*T&C apply.`;
}

function replyFloorPlans() {
  return `🏡 Aryan Abode Floor Plans

✨ 2BHK
• Approx 1200–1215 sft
• Ideal for modern families
• Efficient space planning

✨ 2.5BHK
• Approx 1200–1350 sft
• Extra flexible room space
• Premium layout design

✨ 3BHK
• Approx 1515–1640 sft
• Spacious premium living
• Ideal for larger families

📞 For detailed floor plans and availability:
+91 9346712529`;
}

function reply2BHK() {
  return `� 2BHK flats at Aryan Abode are thoughtfully designed for comfortable modern living.

📐 Size:
Around 1200–1215 sft

✅ Premium layout
✅ Excellent ventilation
✅ East & West facing options
✅ Near schools, hospitals & IT hub

Would you like pricing or a site visit?`;
}

function reply25BHK() {
  return `🏡 Our 2.5BHK flats offer extra flexibility for families needing additional workspace or comfort.

📐 Size:
Around 1200–1350 sft

✨ Spacious interiors
✨ Premium architecture
✨ Smart modern planning

Reply with:
• Price
• Site Visit
• Amenities`;
}

function reply3BHK() {
  return `🏡 Aryan Abode premium 3BHK residences are designed for luxurious family living.

📐 Size:
1515–1640 sft

✨ Spacious premium layouts
✨ Elegant elevation
✨ Excellent connectivity
✨ Ready-to-move lifestyle

📞 Contact us for current availability and pricing.`;
}

function replyAmenities() {
  return `✨ Aryan Abode Lifestyle Amenities

🌿 Peaceful walking track
💪 Outdoor fitness zone
🎯 Kids activity area
🌆 Multi-functional terrace lounge
🚗 Hassle-free parking
🛗 Lift access till terrace
🛡️ Dedicated security cabin
🌳 Relaxing seating plaza
🏡 Premium community living experience

Designed for peaceful modern living.`;
}

function replyLocation() {
  return `📍 Aryan Abode Location Advantages

✈️ Located near the rapidly developing Bhogapuram International Airport corridor

💻 Excellent connectivity to Rushikonda IT Hub and the upcoming Google Data Centre zone

🏖️ Just minutes away from the serene Bheemili Beach coastline

🏥 Close proximity to reputed healthcare facilities including NRI Hospital

🎓 Surrounded by Andhra Pradesh's major educational hub with leading schools, +2 colleges, engineering and medical institutions nearby

🛣️ Well-connected access to National Highway and key growth corridors of Visakhapatnam

Ideal for both investment and premium family living.`;
}

function replySiteVisit() {
  return `🏡 We'd be happy to arrange a site visit for you.

Please share:
• Preferred Date
• Preferred Time

Our sales team will contact you shortly.`;
}

function replyLoan() {
  return `🏦 Loan assistance is available for eligible buyers.

Our team can help guide you through:
• Home loan process
• EMI planning
• Bank support

Please share your contact number for assistance.`;
}

function replyAvailability() {
  return `🏡 Premium units are currently available at Aryan Abode.

Configurations available:
• 2BHK
• 2.5BHK
• 3BHK

⚠️ Selected configurations are moving fast due to increasing demand near the Bhogapuram growth corridor.

📞 Contact our sales team for real-time availability and offers:
+91 9346712529`;
}

function replyBrochure() {
  return `🏡 Aryan Abode Documents Shared

📄 Brochure + RERA documents sent successfully.

📍 Premium apartments near:
• Bhogapuram Airport Corridor
• Rushikonda IT Hub
• Google Data Centre

💰 Starting from ₹4500/sft

Reply with:
• Price
• Site Visit
• Floor Plans

📞 +91 9346712529`;}

function replyFallback() {
  return `🙏 Thank you for contacting Aryan Abode.

Please type:
• Price
• Amenities
• Location
• 2BHK
• 3BHK
• Site Visit
• Loan
• Brochure

for quick assistance.`;
}

function replyAskSiteVisitDetails() {
  return `🏡 We'd be delighted to arrange a site visit for you.

Please share:
• Preferred Date
• Preferred Time

Our sales team will contact you shortly.`;
}

function replySiteVisitConfirm() {
  return `✅ Site visit request received successfully.

🏡 Our sales team will contact you shortly to confirm your visit.

📞 For immediate assistance and bookings:
+91 9346712529`;
}

function replyAskLoanContact() {
  return `🏦 Loan assistance is available for eligible buyers.

Please share your contact number for our finance team.`;
}

function replyLoanConfirm() {
  return `✅ Loan assistance request received successfully.

🏦 Our finance team will contact you shortly.

📞 For urgent assistance:
+91 9346712529`;
}

// =============================================
// Main Reply Router: getAutoReply()
// =============================================
// Takes the user's raw message, converts to lowercase, checks keywords
// in order of priority, and returns the right reply string.
// No API calls — instant, reliable, zero cost.
function getAutoReply(messageText) {
  const msg = messageText.toLowerCase().trim(); // normalize to lowercase

  console.log(`🔍 Keyword check for: "${msg}"`);

  // Welcome — triggered by greetings or explicit menu/help requests
  if (msg.includes("hi") || msg.includes("hello") || msg.includes("hey") || msg.includes("start") || msg === "menu" || msg === "help") {
    console.log("   → Matched: welcome");
    return replyWelcome();
  }

  // Price / budget
  if (msg.includes("price") || msg.includes("cost") || msg.includes("rate") || msg.includes("budget")) {
    console.log("   → Matched: price");
    return replyPrice();
  }

  // 2.5BHK — must be checked BEFORE 2BHK to avoid partial conflict
  if (msg.includes("2.5bhk") || msg.includes("2.5 bhk") || msg.includes("2bhk plus")) {
    console.log("   → Matched: 2.5bhk");
    return reply25BHK();
  }

  // 2BHK
  if (msg.includes("2bhk") || msg.includes("2 bhk")) {
    console.log("   → Matched: 2bhk");
    return reply2BHK();
  }

  // 3BHK
  if (msg.includes("3bhk") || msg.includes("3 bhk")) {
    console.log("   → Matched: 3bhk");
    return reply3BHK();
  }

  // Floor plans — dedicated check, BEFORE amenities to avoid wrong routing
  if (msg === "floor plan" || msg.includes("floor plan")) {
    console.log("   → Matched: floor plans");
    return replyFloorPlans();
  }

  // Amenities / features
  if (msg.includes("amenities") || msg.includes("features") || msg.includes("facilities")) {
    console.log("   → Matched: amenities");
    return replyAmenities();
  }

  // Location / connectivity
  if (msg.includes("location") || msg.includes("map") || msg.includes("connectivity") || msg.includes("where") || msg.includes("area")) {
    console.log("   → Matched: location");
    return replyLocation();
  }

  // Site visit / schedule
  if (msg.includes("site visit") || msg.includes("visit") || msg.includes("schedule") || msg.includes("appointment")) {
    console.log("   → Matched: site visit");
    return replySiteVisit();
  }

  // Loan / finance
  if (msg.includes("loan") || msg.includes("finance") || msg.includes("emi") || msg.includes("bank")) {
    console.log("   → Matched: loan");
    return replyLoan();
  }

  // Availability
  if (msg.includes("availability") || msg.includes("available") || msg.includes("units") || msg.includes("stock")) {
    console.log("   → Matched: availability");
    return replyAvailability();
  }

  // Brochure / PDF request
  if (msg.includes("brochure") || msg.includes("pdf") || msg.includes("catalogue") || msg.includes("details")) {
    console.log("   → Matched: brochure");
    return replyBrochure();
  }

  // No keyword matched — send the help menu
  console.log("   → No match. Sending fallback.");
  return replyFallback();
}

// =============================================
// Lead Helpers: Timestamp, Intent & Classification
// =============================================

// Returns a human-readable IST timestamp: "20 May 2026, 4:25 PM"
function formatTimestamp() {
  const now = new Date();
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const day   = now.getDate();
  const month = months[now.getMonth()];
  const year  = now.getFullYear();
  let hours   = now.getHours();
  const mins  = now.getMinutes().toString().padStart(2, "0");
  const ampm  = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return `${day} ${month} ${year}, ${hours}:${mins} ${ampm}`;
}

// Detects the user's intent from their message text.
function detectIntent(msg) {
  if (msg.includes("brochure") || msg.includes("pdf") || msg.includes("catalogue") || msg.includes("rera"))   return "brochure";
  if (msg.includes("price")  || msg.includes("cost")  || msg.includes("rate")   || msg.includes("budget"))  return "pricing";
  if (msg.includes("floor plan"))                                                                              return "floor_plan";
  if (msg.includes("amenities") || msg.includes("features") || msg.includes("facilities"))                   return "amenities";
  if (msg.includes("location") || msg.includes("map") || msg.includes("connectivity") || msg.includes("area")) return "location";
  if (msg.includes("site visit") || msg.includes("visit") || msg.includes("appointment"))                   return "site_visit";
  if (msg.includes("loan") || msg.includes("finance") || msg.includes("emi") || msg.includes("bank"))       return "loan";
  if (msg.includes("availability") || msg.includes("available") || msg.includes("units"))                   return "availability";
  if (msg.includes("2bhk") || msg.includes("2.5bhk") || msg.includes("3bhk"))                               return "pricing";
  return "unknown";
}

// Classifies the lead as hot / warm / cold / unknown.
function classifyLead(msg) {
  if (msg.includes("site visit") || msg.includes("visit") || msg.includes("booking") || msg.includes("appointment")) return "hot";
  if (msg.includes("price") || msg.includes("loan") || msg.includes("availability") || msg.includes("2bhk") || msg.includes("2.5bhk") || msg.includes("3bhk") || msg.includes("budget") || msg.includes("emi")) return "warm";
  if (msg.includes("brochure") || msg.includes("pdf") || msg.includes("location") || msg.includes("amenities")) return "cold";
  return "unknown";
}

// =============================================
// Lead Capture: saveLead()
// =============================================
// Saves every incoming message to leads.json with enriched CRM data.
// extraData is optional — used to add structured fields like preferred_date, preferred_time.
function saveLead(phone, message, extraData = {}) {
  const leadsFile = path.join(__dirname, "leads.json");
  const msg       = message.toLowerCase().trim();

  // Build enriched lead entry — spread extraData to merge structured fields
  const newLead = {
    phone:     phone,
    message:   message,
    intent:    detectIntent(msg),
    lead_type: classifyLead(msg),
    time:      formatTimestamp(),
    ...extraData,
  };

  // Read existing leads (or start fresh)
  let leads = [];
  if (fs.existsSync(leadsFile)) {
    try {
      leads = JSON.parse(fs.readFileSync(leadsFile, "utf8"));
    } catch (e) {
      leads = [];
    }
  }

  // Append and save
  leads.push(newLead);
  fs.writeFileSync(leadsFile, JSON.stringify(leads, null, 2));

  // Standard lead log
  console.log("\n� Lead saved");
  console.log(`👤 User      : ${phone}`);
  console.log(`💬 Message   : ${message}`);
  console.log(`🎯 Intent    : ${newLead.intent}`);
  console.log(`📊 Lead type : ${newLead.lead_type}`);
  console.log(`🕐 Time      : ${newLead.time}`);

  // Hot lead alert — priority notification for sales team
  if (newLead.lead_type === "hot") {
    console.log("\n🔥 HOT LEAD ALERT");
    console.log(`📞 Phone   : ${phone}`);
    console.log(`💬 Message : ${message}`);
  }
}

// =============================================
// Helper: Parse Site Visit Date & Time
// =============================================
// Splits user's reply into preferred_date and preferred_time.
// Handles: "23 May 2026\n12 PM" or "23 May 2026, 12 PM"
function parseSiteVisitDetails(message) {
  const parts = message.split(/[\n,]/).map(s => s.trim()).filter(s => s.length > 0);
  return {
    preferred_date: parts[0] || message,
    preferred_time: parts[1] || "Not specified",
  };
}

// =============================================
// Admin Notification: notifyAdmin()
// =============================================
// Sends a WhatsApp alert to the owner/admin whenever a hot lead comes in.
// customerPhone — the customer's number
// message       — what they typed (their interest)
async function notifyAdmin(customerPhone, message, details = {}) {
  if (!ADMIN_PHONE_NUMBER) {
    console.warn("⚠️  ADMIN_PHONE_NUMBER not set — skipping admin notification");
    return;
  }

  // Build notification text based on the type of lead
  let notificationText;

  if (details.type === "site_visit") {
    // Structured site visit alert — includes customer's chosen date and time
    notificationText =
`🔥 HOT LEAD ALERT

👤 Customer: ${customerPhone}
📅 Preferred Date: ${details.preferred_date}
🕛 Preferred Time: ${details.preferred_time}

📞 Contact immediately.`;

  } else if (details.type === "loan") {
    // Loan lead alert — includes contact number provided by customer
    notificationText =
`🏦 LOAN LEAD

👤 Customer: ${customerPhone}
📞 Contact Provided: ${message}

🕐 Time: ${formatTimestamp()}

📞 Contact the customer immediately.`;

  } else {
    // Generic hot lead alert — interest keyword received
    notificationText =
`🔥 HOT LEAD ALERT

👤 Customer: ${customerPhone}
💬 Interest: ${message}

🕐 Time:
${formatTimestamp()}

📞 Contact the customer immediately.`;
  }

  try {
    await sendWhatsAppReply(ADMIN_PHONE_NUMBER, notificationText);
    console.log("🚨 Admin notified successfully!");
    console.log(`📞 Admin: ${ADMIN_PHONE_NUMBER}`);
  } catch (err) {
    console.error("❌ Failed to send admin notification:", err.message);
    if (err.response) console.error("   Meta error:", JSON.stringify(err.response.data, null, 2));
  }
}

// =============================================
// Helper: Upload Media to WhatsApp
// =============================================
// Uploads a local file to Meta's servers and returns a media_id.
// WhatsApp Cloud API requires a media_id before you can send a file.
// filePath — absolute path to the file on disk
// mimeType — e.g. "application/pdf" or "image/jpeg"
async function uploadMediaToWhatsApp(filePath, mimeType) {
  const uploadUrl = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/media`;

  // FormData lets us send the file as a multipart/form-data request
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("file", fs.createReadStream(filePath), { contentType: mimeType });

  const response = await axios.post(uploadUrl, form, {
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      ...form.getHeaders(), // sets correct Content-Type with boundary
    },
  });

  return response.data.id; // Meta returns a unique media_id
}

// =============================================
// Helper: Send WhatsApp Document (PDF)
// =============================================
// Uploads the PDF and sends it as a document message.
// to       — recipient phone number
// filePath — path to the PDF on disk
// filename — the filename shown to the WhatsApp user
async function sendWhatsAppDocument(to, filePath, filename) {
  // Check file exists before attempting upload
  if (!fs.existsSync(filePath)) {
    console.error(`❌ PDF not found: ${filePath}`);
    console.error("   Please add brochure.pdf to the media/ folder");
    return null;
  }

  try {
    // Step 1: Upload file → get media_id
    const mediaId = await uploadMediaToWhatsApp(filePath, "application/pdf");

    // Step 2: Send document message using media_id
    const url = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/messages`;
    const response = await axios.post(url, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: to,
      type: "document",
      document: {
        id: mediaId,
        filename: filename,
      },
    }, {
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
    });

    console.log("✅ PDF sent successfully!");
    return response;

  } catch (err) {
    console.error("❌ Error sending PDF:", err.message);
    if (err.response) console.error("   Meta error:", JSON.stringify(err.response.data, null, 2));
    return null; // do not crash — caller will continue
  }
}

// =============================================
// Reply Router: handleReply()
// =============================================
// Central handler for every incoming message.
// Handles lead saving, admin notifications, session state, and replies.
//
// Priority order:
//   0. Normalize message + guard against empty
//   1. Init session for new users
//   2. Resolve numeric menu (1–8) to keyword
//   3. Active session: awaiting_site_visit_details
//   4. Active session: awaiting_loan_contact
//   5. Save lead + notify admin for hot leads (regular flow)
//   6. First interaction → welcome
//   7. Brochure / RERA → send PDFs
//   8. Site visit keywords → set state
//   9. Loan keywords → set state
//  10. All other keywords → getAutoReply()
async function handleReply(senderNumber, messageText) {

  // ------------------------------------------
  // Step 0: ONE canonical variable — used everywhere below
  // ------------------------------------------
  let normalizedMessage = messageText ? messageText.toLowerCase().trim() : "";
  if (!normalizedMessage) {
    console.log("⚠️  Empty message received — skipping reply");
    return;
  }

  // ------------------------------------------
  // Step 1: Initialise session object for new users
  // ------------------------------------------
  if (!userSessions[senderNumber]) {
    userSessions[senderNumber] = {};
  }
  const session = userSessions[senderNumber];

  // ------------------------------------------
  // Step 2: Resolve numeric menu selections to keywords
  // ------------------------------------------
  const numericMap = {
    "1": "price",
    "2": "floor plan",
    "3": "amenities",
    "4": "location",
    "5": "site visit",
    "6": "loan",
    "7": "availability",
    "8": "brochure",
  };
  if (numericMap[normalizedMessage]) {
    console.log(`🔢 Menu number "${normalizedMessage}" → "${numericMap[normalizedMessage]}"`);
    normalizedMessage = numericMap[normalizedMessage];
  }

  // ------------------------------------------
  // Priority 3: Active session — awaiting_site_visit_details
  // ------------------------------------------
  // User previously triggered the site visit flow.
  // Their next message is their preferred date and time.
  if (session.state === "awaiting_site_visit_details") {
    console.log(`� Site visit details from ${senderNumber}: "${normalizedMessage}"`);

    // Parse date and time from user's reply
    const details = parseSiteVisitDetails(normalizedMessage);
    console.log(`   📅 Date : ${details.preferred_date}`);
    console.log(`   🕐 Time : ${details.preferred_time}`);

    // Save structured lead entry with date/time
    saveLead(senderNumber, normalizedMessage, {
      intent:         "site_visit",
      lead_type:      "hot",
      preferred_date: details.preferred_date,
      preferred_time: details.preferred_time,
    });
    console.log("� Lead saved successfully");

    // Notify admin with structured details
    await notifyAdmin(senderNumber, normalizedMessage, { type: "site_visit", ...details });

    // Clear only the state — preserve the welcomed flag
    delete session.state;

    await sendWhatsAppReply(senderNumber, replySiteVisitConfirm());
    console.log("📅 Site visit scheduled and confirmed!");
    console.log("──────────────────────────────────────\n");
    return;
  }

  // ------------------------------------------
  // Priority 4: Active session — awaiting_loan_contact
  // ------------------------------------------
  // User triggered the loan flow.
  // Their next message is their contact number.
  if (session.state === "awaiting_loan_contact") {
    console.log(`🏦 Loan contact from ${senderNumber}: "${normalizedMessage}"`);

    // Save structured loan lead
    saveLead(senderNumber, normalizedMessage, {
      intent:           "loan",
      lead_type:        "warm",
      contact_provided: normalizedMessage,
    });
    console.log("💾 Loan lead saved successfully");

    // Notify admin
    await notifyAdmin(senderNumber, normalizedMessage, { type: "loan" });

    // Clear state
    delete session.state;

    await sendWhatsAppReply(senderNumber, replyLoanConfirm());
    console.log("🏦 Loan lead received and confirmed!");
    console.log("──────────────────────────────────────\n");
    return;
  }

  // ------------------------------------------
  // Priority 5: Save lead + hot lead admin alert (regular messages)
  // ------------------------------------------
  saveLead(senderNumber, normalizedMessage);
  console.log("💾 Lead saved successfully");

  // Notify admin if this is a hot lead and sender is not the admin
  if (senderNumber !== ADMIN_PHONE_NUMBER && classifyLead(normalizedMessage) === "hot") {
    console.log("🔥 HOT LEAD detected — notifying admin");
    await notifyAdmin(senderNumber, normalizedMessage);
  }

  // ------------------------------------------
  // Priority 6: First interaction — welcome the user
  // ------------------------------------------
  if (!session.welcomed) {
    session.welcomed = true;
    console.log(`👋 First interaction from ${senderNumber} — sending welcome`);
    await sendWhatsAppReply(senderNumber, replyWelcome());
    console.log("✅ Welcome sent!");
    console.log("──────────────────────────────────────\n");
    return;
  }

  // ------------------------------------------
  // Priority 7: Brochure / RERA — send 2 PDFs + follow-up text
  // ------------------------------------------
  if (normalizedMessage.includes("brochure") || normalizedMessage.includes("pdf") || normalizedMessage.includes("catalogue") || normalizedMessage.includes("details") || normalizedMessage.includes("rera")) {
    const brochurePath = path.join(__dirname, "media", "brochure.pdf");
    const reraPath     = path.join(__dirname, "media", "rera.pdf");

    console.log("📄 Sending brochure PDF...");
    await sendWhatsAppDocument(senderNumber, brochurePath, "Aryan_Abode_Brochure.pdf");
    console.log("📄 Sending RERA PDF...");
    await sendWhatsAppDocument(senderNumber, reraPath, "Aryan_Abode_RERA.pdf");
    await sendWhatsAppReply(senderNumber, replyBrochure());
    console.log("📄 Brochure sent successfully!");
    console.log("──────────────────────────────────────\n");
    return;
  }

  // ------------------------------------------
  // Priority 8: Site visit keywords → start conversation
  // ------------------------------------------
  if (normalizedMessage.includes("site visit") || normalizedMessage.includes("visit") || normalizedMessage.includes("schedule") || normalizedMessage.includes("appointment")) {
    session.state = "awaiting_site_visit_details";
    console.log(`📅 Site visit flow started for ${senderNumber}`);
    await sendWhatsAppReply(senderNumber, replyAskSiteVisitDetails());
    console.log("──────────────────────────────────────\n");
    return;
  }

  // ------------------------------------------
  // Priority 9: Loan keywords → start conversation
  // ------------------------------------------
  if (normalizedMessage.includes("loan") || normalizedMessage.includes("finance") || normalizedMessage.includes("emi") || normalizedMessage.includes("bank")) {
    session.state = "awaiting_loan_contact";
    console.log(`🏦 Loan flow started for ${senderNumber}`);
    await sendWhatsAppReply(senderNumber, replyAskLoanContact());
    console.log("──────────────────────────────────────\n");
    return;
  }

  // ------------------------------------------
  // Priority 10: All other messages — keyword text reply
  // ------------------------------------------
  const replyText = getAutoReply(normalizedMessage);
  const replyResponse = await sendWhatsAppReply(senderNumber, replyText);
  const replyWamid = replyResponse.data?.messages?.[0]?.id || "N/A";
  console.log("✅ Reply sent!");
  console.log(`📡 Meta HTTP Status : ${replyResponse.status}`);
  console.log(`🪪  Reply wamid      : ${replyWamid}`);
  console.log("──────────────────────────────────────\n");
}

// =============================================
// Helper: Send a WhatsApp Reply
// =============================================

// Reusable function so both /send-message and /webhook can send messages
// without duplicating the axios code.
// to      — recipient phone number (with country code, no +)
// message — text to send
async function sendWhatsAppReply(to, message) {
  const url = `https://graph.facebook.com/v22.0/${PHONE_NUMBER_ID}/messages`;

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to,
    type: "text",
    text: {
      preview_url: false,
      body: message,
    },
  };

  // Send the message and return the full axios response
  const response = await axios.post(url, payload, {
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
  });

  return response;
}

// =============================================
// GET /webhook — Meta Webhook Verification
// =============================================

// Meta calls this once when you first register your webhook URL.
// It sends three query params and expects hub.challenge back if the
// verify_token matches what you set in your .env file.
app.get("/webhook", (req, res) => {
  console.log("\n──────────────────────────────────────");
  console.log("🔔 Webhook verification request received from Meta");

  // Read the three query parameters Meta sends
  const mode      = req.query["hub.mode"];
  const token     = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  console.log(`  hub.mode         : ${mode}`);
  console.log(`  hub.verify_token : ${token}`);
  console.log(`  hub.challenge    : ${challenge}`);

  // Check mode is "subscribe" AND the token matches our secret
  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("✅ Webhook verified successfully! Returning challenge.");
    console.log("──────────────────────────────────────\n");

    // Respond with the challenge number — Meta will confirm the webhook
    return res.status(200).send(challenge);
  }

  // If the token doesn't match, reject the request
  console.error("❌ Webhook verification failed — token mismatch or wrong mode");
  console.error(`   Expected VERIFY_TOKEN : ${VERIFY_TOKEN}`);
  console.error(`   Received token        : ${token}`);
  console.log("──────────────────────────────────────\n");
  return res.sendStatus(403);
});

// =============================================
// POST /webhook — Receive Incoming Messages
// =============================================

// Meta sends a POST to this URL every time someone messages your WhatsApp number.
// We parse the payload, log the message, then send an automatic reply.
app.post("/webhook", async (req, res) => {
  console.log("\n──────────────────────────────────────");
  console.log("📩 Incoming webhook POST from Meta");

  // Always respond 200 immediately — Meta will retry if it doesn't get 200 fast
  res.sendStatus(200);

  try {
    const body = req.body;

    // Log the raw payload for debugging
    console.log("📦 Raw webhook payload:");
    console.log(JSON.stringify(body, null, 2));

    // Confirm this webhook is from WhatsApp (not some other Meta product)
    if (body.object !== "whatsapp_business_account") {
      console.warn("⚠️  Received webhook but object is not 'whatsapp_business_account'. Ignoring.");
      return;
    }

    // Safely dig into the nested Meta payload structure:
    // body → entry[0] → changes[0] → value → messages[0]
    const entry   = body.entry?.[0];
    const changes = entry?.changes?.[0];
    const value   = changes?.value;

    // Check if this change actually contains a messages array
    if (!value?.messages || value.messages.length === 0) {
      console.log("ℹ️  Webhook received but no messages found (could be a status update). Ignoring.");
      console.log("──────────────────────────────────────\n");
      return;
    }

    const incomingMessage = value.messages[0];
    const messageId     = incomingMessage.id;

    // ------------------------------------------
    // Duplicate check — ignore events Meta re-sends
    // ------------------------------------------
    if (processedMessages.has(messageId)) {
      console.log(`⚠️  Duplicate message ignored: ${messageId}`);
      console.log("──────────────────────────────────────\n");
      return;
    }

    // Only handle text messages for now
    if (incomingMessage.type !== "text") {
      console.log(`ℹ️  Received a non-text message (type: ${incomingMessage.type}). Ignoring for now.`);
      console.log("──────────────────────────────────────\n");
      return;
    }

    // Extract sender number and message text
    const senderNumber  = incomingMessage.from;           // e.g. "919346712529"
    const messageText   = incomingMessage.text?.body;     // e.g. "Hi"
    const senderName    = value.contacts?.[0]?.profile?.name || "Unknown";

    // Log the incoming message clearly
    console.log("──────────────────────────────────────");
    console.log(`👤 Sender name   : ${senderName}`);
    console.log(`📞 Sender number : ${senderNumber}`);
    console.log(`💬 Message text  : ${messageText}`);
    console.log(`🪪  Message ID    : ${messageId}`);
    console.log("──────────────────────────────────────");

    // ------------------------------------------
    // Route to handleReply — all lead saving, admin notifications,
    // session management, and replies happen inside there.
    // ------------------------------------------
    await handleReply(senderNumber, messageText);

    // Mark as processed — any re-send of this wamid will be ignored above
    processedMessages.add(messageId);

  } catch (error) {
    // Log errors but do NOT crash — we already sent 200 to Meta above
    console.error("❌ Error while processing incoming webhook:");

    if (error.response) {
      console.error(`📡 Meta HTTP Status : ${error.response.status}`);
      console.error("📋 Meta error body  :", JSON.stringify(error.response.data, null, 2));
    } else {
      console.error("💥 Error details    :", error.message);
    }

    console.log("──────────────────────────────────────\n");
  }
});

// =============================================
// Start the Server
// =============================================

app.listen(PORT, () => {
  console.log("=============================================");
  console.log(`🚀 Aryan Abode AI server is running!`);
  console.log(`🌐 URL: http://localhost:${PORT}`);
  console.log(`📞 Phone Number ID: ${PHONE_NUMBER_ID}`);
  console.log("=============================================");
});
