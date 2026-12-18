// Every customer-facing email, built on the shared layout in lib/email.js.
import { layout, textVersion, escapeHtml, unsubscribeUrl, preferencesUrl, BRAND } from "@/lib/email";
import { jobLevel, LEVEL_LABEL } from "@/lib/levels";

const C = { navy: "#1e293b", text: "#1f2937", muted: "#4b5563", hairline: "#e2e8f0", blue: "#2563eb", amber: "#b45309" };

// ---------- Job alert (transactional: user opted in to alerts) ----------
const MAX_LISTED = 20;

const APP_STORE_LINK = "https://apps.apple.com/us/app/petes-postings/id6838888333";
// Opens the App Store straight to "Write a Review".
const APP_REVIEW_URL = "https://apps.apple.com/app/id6838888333?action=write-review";

export function alertEmail({ jobs: allJobs, firstName, userId, hasApp = false }) {
  // Cap the list so a backlog never produces a 100-row email; the CTA covers the rest.
  const jobs = allJobs.slice(0, MAX_LISTED);
  const hidden = allJobs.length - jobs.length;
  const grouped = {};
  for (const job of jobs) (grouped[job.bank || "Other"] ||= []).push(job);
  const banks = Object.keys(grouped);
  const n = allJobs.length;

  const subject = n === 1
    ? `New at ${banks[0]}: ${truncate(jobs[0].title, 40)}`
    : `${n} new roles at ${banks.length === 1 ? banks[0] : `${banks[0]} and ${banks.length - 1} more`}`;
  const preheader = n === 1 ? `${jobs[0].location || ""}`.trim() : jobs.slice(0, 2).map((j) => j.title).join(" · ");

  let body = "";
  for (const bank of banks) {
    body += `<h2 style="margin:20px 0 4px;font-size:14px;line-height:20px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:${C.muted};">${escapeHtml(bank)}</h2>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">`;
    for (const job of grouped[bank]) {
      const level = jobLevel(job.title);
      const type = LEVEL_LABEL[level];
      const typeColor = level === "intern" ? C.amber : C.blue;
      body += `
  <tr>
    <td style="padding:12px 0;border-top:1px solid ${C.hairline};">
      <a href="${escapeHtml(job.link)}" style="font-size:16px;line-height:22px;font-weight:600;color:${C.navy};text-decoration:underline;text-decoration-color:${C.hairline};">${escapeHtml(job.title)}</a>
      <div style="margin-top:4px;font-size:14px;line-height:20px;color:${C.muted};">${escapeHtml(job.location || "Location not listed")} &nbsp;&middot;&nbsp; <span style="font-weight:600;color:${typeColor};">${type}</span></div>
    </td>
  </tr>`;
    }
    body += `</table>`;
  }
  if (hidden > 0) body += `<p style="margin:16px 0 0;font-size:15px;line-height:22px;color:${C.muted};">Plus ${hidden} more on the Recent tab.</p>`;

  const footer = {
    reason: "You get this email because you turned on job alerts in your Pete&rsquo;s Postings dashboard.",
    unsubscribeUrl: unsubscribeUrl(userId),
    preferencesUrl,
    contactCard: true,
  };
  const html = layout({
    title: subject,
    preheader,
    heading: n === 1 ? "A new role matches your alerts" : `${n} new roles match your alerts`,
    intro: `${firstName ? `Hi ${escapeHtml(firstName)}, ` : ""}${n === 1 ? "this posting" : "these postings"} went live in the last few minutes. Early applications get read first.`,
    body,
    cta: { label: "See every recent posting", url: `${BRAND.site}/recent` },
    // App users: ask for a review. Everyone else: point them to the app.
    outro: hasApp
      ? `<span style="font-size:14px;color:${C.muted};">Enjoying Pete&rsquo;s Postings? <a href="${APP_REVIEW_URL}" style="color:${C.navy};font-weight:600;">Leave a quick review on the App Store</a>. It helps other students find us.</span>`
      : `<span style="font-size:14px;color:${C.muted};">Get alerts as push notifications: <a href="${APP_STORE_LINK}" style="color:${C.navy};font-weight:600;">download the iPhone app</a>.</span>`,
    footer,
  });
  const text = textVersion([
    n === 1 ? "A new role matches your alerts" : `${n} new roles match your alerts`,
    "",
    ...banks.flatMap((bank) => [bank.toUpperCase(), ...grouped[bank].map((j) => `- ${j.title} (${j.location || "location not listed"})\n  ${j.link}`), ""]),
    `See every recent posting: ${BRAND.site}/recent`,
    "",
    hasApp ? `Enjoying Pete's Postings? Leave a quick review on the App Store: ${APP_REVIEW_URL}` : `Get alerts as push notifications in the iPhone app: ${APP_STORE_LINK}`,
  ], footer);
  return { subject, html, text };
}

// ---------- Saved roles (sent when someone taps "Email me these" on the Saved tab) ----------
export function savedJobsEmail({ firstName, jobs, statuses = {} }) {
  const n = jobs.length;
  const grouped = {};
  for (const job of jobs) (grouped[job.bank || "Other"] ||= []).push(job);
  const banks = Object.keys(grouped);
  const applied = (job) => Boolean(statuses[job.link]?.appliedAt);
  const subject = `Your ${n} saved ${n === 1 ? "role" : "roles"}`;

  let body = "";
  for (const bank of banks) {
    body += `<h2 style="margin:20px 0 4px;font-size:14px;line-height:20px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:${C.muted};">${escapeHtml(bank)}</h2>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">`;
    for (const job of grouped[bank]) {
      const level = jobLevel(job.title);
      body += `
  <tr>
    <td style="padding:12px 0;border-top:1px solid ${C.hairline};">
      <a href="${escapeHtml(job.link)}" style="font-size:16px;line-height:22px;font-weight:600;color:${C.navy};text-decoration:underline;text-decoration-color:${C.hairline};">${escapeHtml(job.title)}</a>
      <div style="margin-top:4px;font-size:14px;line-height:20px;color:${C.muted};">${escapeHtml(job.location || "Location not listed")} &nbsp;&middot;&nbsp; <span style="font-weight:600;color:${level === "intern" ? C.amber : C.blue};">${LEVEL_LABEL[level]}</span>${applied(job) ? ` &nbsp;&middot;&nbsp; <span style="font-weight:600;color:#15803d;">Applied</span>` : ""}</div>
    </td>
  </tr>`;
    }
    body += `</table>`;
  }

  const footer = { reason: "You get this email because you asked for your saved roles in Pete&rsquo;s Postings." };
  const html = layout({
    title: subject,
    preheader: jobs.slice(0, 2).map((j) => j.title).join(" · "),
    heading: subject,
    intro: `${firstName ? `Hi ${escapeHtml(firstName)}, ` : ""}here ${n === 1 ? "is the role" : "are the roles"} you saved. Each link opens the posting on the firm&rsquo;s site.`,
    body,
    footer,
  });
  const text = textVersion([
    subject,
    "",
    ...banks.flatMap((bank) => [bank.toUpperCase(), ...grouped[bank].map((j) => `- ${j.title} (${j.location || "location not listed"})${applied(j) ? " - Applied" : ""}\n  ${j.link}`), ""]),
  ], footer);
  return { subject, html, text };
}

// ---------- Welcome (transactional, not promotional) ----------
export function welcomeEmail({ firstName, bankCount = 20 }) {
  const subject = "Welcome to Pete's Postings";
  const html = layout({
    title: subject,
    preheader: `Finance roles from ${bankCount} firms, checked around the clock.`,
    heading: `Welcome${firstName ? `, ${escapeHtml(firstName)}` : ""}`,
    intro: `Your account is ready. Pete&rsquo;s Postings pulls finance roles, from internships to VP, straight from ${bankCount} firms&rsquo; career sites and checks them around the clock, so you see a posting before it reaches the job boards.`,
    body: `
<h2 style="margin:8px 0 8px;font-size:16px;line-height:22px;font-weight:700;color:${C.navy};">Three things to do first</h2>
<ol style="margin:0 0 20px;padding-left:22px;font-size:16px;line-height:26px;color:${C.text};">
  <li><a href="${BRAND.site}/jobs" style="color:${C.blue};">Browse the live feed</a> and filter by bank, location, and role type.</li>
  <li>Bookmark roles you plan to apply to. They stay in <a href="${BRAND.site}/saved" style="color:${C.blue};">Saved jobs</a>.</li>
  <li>Turn on <a href="${BRAND.site}/notifications" style="color:${C.blue};">alerts</a> for the banks you care about to get a text or email within minutes of a posting.</li>
</ol>
<p style="margin:0 0 20px;font-size:16px;line-height:24px;color:${C.text};">What to expect from us by email: a confirmation when you change alert settings, and job alerts only if you turn them on. Nothing else.</p>`,
    cta: { label: "Open the live feed", url: `${BRAND.site}/jobs` },
    outro: `Questions? Reply to this email and it reaches Pete directly.`,
    footer: {},
  });
  const text = textVersion([
    `Welcome${firstName ? `, ${firstName}` : ""}`,
    "",
    `Your account is ready. Pete's Postings pulls finance roles, from internships to VP, straight from ${bankCount} firms' career sites and checks them around the clock.`,
    "",
    "Three things to do first:",
    `1. Browse the live feed: ${BRAND.site}/jobs`,
    `2. Bookmark roles you plan to apply to: ${BRAND.site}/saved`,
    `3. Turn on alerts for the banks you care about: ${BRAND.site}/notifications`,
    "",
    "What to expect by email: a confirmation when you change alert settings, and job alerts only if you turn them on.",
    "",
    "Questions? Reply to this email and it reaches Pete directly.",
  ]);
  return { subject, html, text };
}

// ---------- Alert preferences confirmation (transactional) ----------
// Settings as stacked label/value pairs (not a two-column table), so they read well on a phone.
function settingsRows({ enabled, smsEnabled, phoneNumber, bankNames, categories, jobTypeLabel, city }) {
  return [
    ["Texts", smsEnabled ? `On${phoneNumber ? `, to ${formatPhone(phoneNumber)}` : ""}` : "Off"],
    ["Emails", enabled ? "On" : "Off"],
    ["Roles", jobTypeLabel],
    ["Areas", categories.length ? categories.join(", ") : "Open to anything"],
    ["Banks", bankNames.length ? bankNames.join(", ") : "All banks"],
    ["City", city || "Anywhere"],
  ];
}
function settingsHtml(rows) {
  return `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 20px;border-collapse:collapse;">
  ${rows.map(([k, v], i) => `<tr><td style="padding:10px 0;${i ? `border-top:1px solid ${C.hairline};` : ""}">
    <div style="font-size:12px;line-height:16px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:${C.muted};">${escapeHtml(k)}</div>
    <div style="margin-top:2px;font-size:16px;line-height:22px;font-weight:600;color:${C.navy};">${escapeHtml(v)}</div>
  </td></tr>`).join("")}
</table>`;
}

export function prefsEmail({ firstName, isFirstSetup, enabled, smsEnabled, phoneNumber, bankNames, categories, jobTypeLabel, city, userId }) {
  const subject = isFirstSetup ? "Your job alerts are on" : "Your alert preferences changed";
  const rows = settingsRows({ enabled, smsEnabled, phoneNumber, bankNames, categories, jobTypeLabel, city });
  const footer = { reason: "You get this email because you changed your alert settings on Pete&rsquo;s Postings.", unsubscribeUrl: unsubscribeUrl(userId), preferencesUrl, contactCard: true };
  const html = layout({
    title: subject,
    preheader: enabled || smsEnabled ? "You'll hear within minutes of a matching posting." : "Alerts are off. Turn them back on any time.",
    heading: subject,
    intro: `${firstName ? `Hi ${escapeHtml(firstName)}, ` : ""}${isFirstSetup ? "here is what you will be alerted about." : "here is what is active now."}`,
    body: settingsHtml(rows) + `<p style="margin:0 0 4px;font-size:16px;line-height:24px;color:${C.text};">Alerts go out within minutes of a matching posting, any time of day. Change these settings whenever you like.</p>`,
    cta: { label: "Browse open roles", url: `${BRAND.site}/jobs` },
    footer,
  });
  const text = textVersion([subject, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", "Alerts go out within minutes of a matching posting.", `Browse open roles: ${BRAND.site}/jobs`], footer);
  return { subject, html, text };
}

// ---------- Welcome + first alert setup, in one email ----------
// Sent instead of both the welcome and "Your job alerts are on" when someone sets up alerts
// right after signing up (the scheduled welcome is cancelled; see lib/alert-prefs.js).
export function welcomeAlertsEmail({ firstName, bankCount, userId, ...prefs }) {
  const subject = "Welcome to Pete's Postings. Your alerts are on.";
  const rows = settingsRows(prefs);
  const footer = { reason: "You get this email because you created an account and set up alerts on Pete&rsquo;s Postings.", unsubscribeUrl: unsubscribeUrl(userId), preferencesUrl, contactCard: true };
  const how = prefs.smsEnabled ? "text you" : "email you";
  const html = layout({
    title: subject,
    preheader: `We check ${bankCount} firms around the clock and ${how} the moment a match posts.`,
    heading: `Welcome${firstName ? `, ${escapeHtml(firstName)}` : ""}. You're set.`,
    intro: `We check ${bankCount} firms&rsquo; career sites around the clock. The moment a role matching your alerts goes up, we&rsquo;ll ${how}, so you can apply before it hits the job boards.`,
    body: `<p style="margin:0 0 4px;font-size:14px;line-height:20px;font-weight:700;color:${C.muted};">Your alerts</p>` + settingsHtml(rows)
      + `<p style="margin:0 0 4px;font-size:16px;line-height:24px;color:${C.text};">Every open role is on Browse. Change your alerts anytime from the Alerts button next to the filters.</p>`,
    cta: { label: "Browse open roles", url: `${BRAND.site}/jobs` },
    outro: "Questions? Reply to this email and it reaches Pete directly.",
    footer,
  });
  const text = textVersion([
    `Welcome${firstName ? `, ${firstName}` : ""}. You're set.`,
    "",
    `We check ${bankCount} firms' career sites around the clock. The moment a role matching your alerts goes up, we'll ${how}.`,
    "",
    "Your alerts:",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    `Browse open roles: ${BRAND.site}/jobs`,
    "",
    "Questions? Reply to this email and it reaches Pete directly.",
  ], footer);
  return { subject, html, text };
}

// ---------- Club partnership: confirmation to the requester ----------
export function clubConfirmationEmail({ contactName, clubName, schoolName }) {
  const subject = `We got your inquiry for ${clubName}`;
  const html = layout({
    title: subject,
    preheader: "Pete will reply within 24 hours.",
    heading: "Thanks, we have your inquiry",
    intro: `Hi ${escapeHtml(contactName)}, thanks for reaching out about a club partnership for <strong>${escapeHtml(clubName)}</strong> at <strong>${escapeHtml(schoolName)}</strong>. Pete will reply within 24 hours.`,
    body: `
<h2 style="margin:8px 0 8px;font-size:16px;line-height:22px;font-weight:700;color:${C.navy};">What club membership includes</h2>
<ul style="margin:0 0 20px;padding-left:22px;font-size:16px;line-height:26px;color:${C.text};">
  <li>Every Pro feature for every member</li>
  <li>The Recent tab: every posting from the last 48 hours</li>
  <li>Saved jobs across all banks</li>
  <li>Text and email alerts within minutes of a posting</li>
  <li>Member verification through student email</li>
</ul>`,
    cta: { label: "Browse the live feed meanwhile", url: `${BRAND.site}/jobs` },
    outro: "Need to add something? Reply to this email.",
    footer: {},
  });
  const text = textVersion([`Thanks, we have your inquiry for ${clubName} at ${schoolName}.`, "Pete will reply within 24 hours.", "", `Browse the live feed meanwhile: ${BRAND.site}/jobs`]);
  return { subject, html, text };
}

// ---------- Club partnership: internal notice to Pete ----------
export function clubInquiryEmail({ schoolName, clubName, memberCount, contactName, contactEmail }) {
  const subject = `Club inquiry: ${clubName} at ${schoolName}`;
  const rows = [["School", schoolName], ["Club", clubName], ["Members", memberCount || "Not given"], ["Contact", contactName], ["Email", contactEmail]];
  const html = layout({
    title: subject,
    heading: "New club partnership inquiry",
    body: `<table cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 20px;border-collapse:collapse;"><tbody>${rows.map(([k, v]) => `<tr><th scope="row" style="text-align:left;padding:10px 12px 10px 0;font-size:15px;font-weight:500;color:${C.muted};border-top:1px solid ${C.hairline};width:35%;">${escapeHtml(k)}</th><td style="padding:10px 0;font-size:15px;font-weight:600;color:${C.navy};border-top:1px solid ${C.hairline};">${escapeHtml(v)}</td></tr>`).join("")}</tbody></table>`,
    cta: { label: `Reply to ${contactName}`, url: `mailto:${contactEmail}` },
    footer: {},
  });
  const text = textVersion([subject, "", ...rows.map(([k, v]) => `${k}: ${v}`)]);
  return { subject, html, text };
}

export function companyRequestEmail({ company, name, email }) {
  const subject = `Company request: ${company}`;
  const rows = [["Company", company], ["From", name || "Not given"], ["Email", email]];
  const html = layout({
    title: subject,
    heading: "A Pro member asked for a new company",
    body: `<table cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 20px;border-collapse:collapse;"><tbody>${rows.map(([k, v]) => `<tr><th scope="row" style="text-align:left;padding:10px 12px 10px 0;font-size:15px;font-weight:500;color:${C.muted};border-top:1px solid ${C.hairline};width:35%;">${escapeHtml(k)}</th><td style="padding:10px 0;font-size:15px;font-weight:600;color:${C.navy};border-top:1px solid ${C.hairline};">${escapeHtml(v)}</td></tr>`).join("")}</tbody></table>`,
    cta: { label: `Reply to ${name || email}`, url: `mailto:${email}` },
    footer: {},
  });
  const text = textVersion([subject, "", ...rows.map(([k, v]) => `${k}: ${v}`)]);
  return { subject, html, text };
}

// ---------- New member notice (internal: to the owners, on every sign-up and subscription) ----------
export const NEW_MEMBER_NOTICE_TO = ["pete@petespostings.com", "mehdimoulaydaoudi@gmail.com"];

export function newMemberEmail({ subject, heading, rows }) {
  const html = layout({
    title: subject,
    heading,
    body: `<table cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 20px;border-collapse:collapse;"><tbody>${rows.map(([k, v]) => `<tr><th scope="row" style="text-align:left;padding:10px 12px 10px 0;font-size:15px;font-weight:500;color:${C.muted};border-top:1px solid ${C.hairline};width:35%;">${escapeHtml(k)}</th><td style="padding:10px 0;font-size:15px;font-weight:600;color:${C.navy};border-top:1px solid ${C.hairline};">${escapeHtml(v)}</td></tr>`).join("")}</tbody></table>`,
    footer: {},
  });
  const text = textVersion([subject, "", ...rows.map(([k, v]) => `${k}: ${v}`)]);
  return { subject, html, text };
}

function truncate(s, n) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }
function formatPhone(p) { const d = String(p).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p; }

// ---------- Finish setting up (one reminder to someone who stopped at /start's sign-up step) ----------
export function startReminderEmail({ summary, resumeUrl, unsubscribeUrl: unsub }) {
  const subject = "Your job alerts are almost ready";
  const what = summary ? `alerts for ${escapeHtml(summary)}` : "your job alerts";
  const footer = { reason: "You get this one-time email because you entered your email while setting up alerts on Pete&rsquo;s Postings.", unsubscribeUrl: unsub };
  const html = layout({
    title: subject,
    preheader: "One step left: make your free account and the alerts turn on.",
    heading: "One step left",
    intro: `You picked your firms, roles and location, but didn&rsquo;t finish making your account, so ${what} aren&rsquo;t on yet. Your answers are saved. Finishing takes a few seconds.`,
    cta: { label: "Finish setting up", url: resumeUrl },
    outro: "Roles fill fast, and the alert is how you hear about one the moment it posts. Questions? Reply and it reaches Pete directly.",
    footer,
  });
  const text = textVersion([
    "One step left",
    "",
    `You picked your firms, roles and location, but didn't finish making your account, so ${summary ? `alerts for ${summary}` : "your job alerts"} aren't on yet. Your answers are saved.`,
    "",
    `Finish setting up: ${resumeUrl}`,
  ], footer);
  return { subject, html, text };
}
