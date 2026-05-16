const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { list, put, del } = require("@vercel/blob");

const ROOT = path.join(__dirname, "..");
const STATEMENTS_DIR = path.join(ROOT, "statements");
const STATIC_DIR = path.join(ROOT, "static");
const PROBLEMS_MANIFEST = path.join(ROOT, "problems.md");
const BLOB_PREFIX = "submissions/";

const MIME = {
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".txt": "text/plain; charset=utf-8",
    ".html": "text/html; charset=utf-8",
};

function normalizeProblemName(raw) {
    return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function stem(filename) {
    const ext = path.extname(filename);
    return ext ? filename.slice(0, -ext.length) : filename;
}

async function buildSubmissionLookup() {
    try {
        const { blobs } = await list({ prefix: BLOB_PREFIX });
        const lookup = {};
        for (const blob of blobs) {
            const filename = blob.pathname.slice(BLOB_PREFIX.length);
            const slug = normalizeProblemName(stem(filename));
            if (!slug) continue;
            (lookup[slug] ||= []).push(blob);
        }
        return lookup;
    } catch (err) {
        console.error("Blob list failed:", err);
        return {};
    }
}

function buildStatementLookup() {
    const lookup = {};
    let entries;
    try {
        entries = fs.readdirSync(STATEMENTS_DIR);
    } catch {
        return lookup;
    }
    for (const name of entries) {
        const full = path.join(STATEMENTS_DIR, name);
        if (!fs.statSync(full).isFile()) continue;
        const slug = normalizeProblemName(stem(name));
        if (!slug) continue;
        if (!lookup[slug]) lookup[slug] = full;
    }
    return lookup;
}

function parseManifest(filePath) {
    const outline = [];
    let currentH1 = null;
    let currentH2 = null;
    let text;
    try {
        text = fs.readFileSync(filePath, "utf8");
    } catch {
        return outline;
    }
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith("# ")) {
            currentH1 = { title: line.slice(2).trim(), sections: [] };
            outline.push(currentH1);
            currentH2 = null;
            continue;
        }
        if (line.startsWith("## ")) {
            if (!currentH1) {
                currentH1 = { title: "General", sections: [] };
                outline.push(currentH1);
            }
            currentH2 = { title: line.slice(3).trim(), problems: [] };
            currentH1.sections.push(currentH2);
            continue;
        }
        if (line.startsWith("-") || line.startsWith("*")) {
            if (!currentH1) {
                currentH1 = { title: "General", sections: [] };
                outline.push(currentH1);
            }
            if (!currentH2) {
                currentH2 = { title: "Misc", problems: [] };
                currentH1.sections.push(currentH2);
            }
            const problemName = line.replace(/^[-*\s]+/, "").trim();
            if (problemName) {
                currentH2.problems.push({
                    name: problemName,
                    slug: normalizeProblemName(problemName),
                });
            }
        }
    }
    return outline;
}

function problemIndex() {
    const outline = parseManifest(PROBLEMS_MANIFEST);
    const index = {};
    for (const h of outline) {
        for (const s of h.sections || []) {
            for (const p of s.problems || []) {
                if (p.slug) index[p.slug] = p.name;
            }
        }
    }
    return index;
}

async function buildChecklist() {
    const outline = parseManifest(PROBLEMS_MANIFEST);
    const submissions = await buildSubmissionLookup();
    const statements = buildStatementLookup();
    let total = 0;
    let completed = 0;
    for (const block of outline) {
        for (const section of block.sections || []) {
            for (const problem of section.problems || []) {
                total += 1;
                const attached = submissions[problem.slug] || [];
                problem.files = attached.map((b) => path.basename(b.pathname));
                if (attached.length) {
                    try {
                        const resp = await fetch(attached[0].url);
                        problem.solution_text = await resp.text();
                    } catch {
                        problem.solution_text = "";
                    }
                } else {
                    problem.solution_text = "";
                }
                problem.completed = attached.length > 0;
                problem.statement_available = problem.slug in statements;
                if (problem.completed) completed += 1;
            }
        }
    }
    return { outline, stats: { total, completed } };
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderIndex(checklist, stats, manifestExists) {
    const blocks = checklist
        .map((heading) => {
            const sections = (heading.sections || [])
                .map((section) => {
                    const items = (section.problems || [])
                        .map((problem) => {
                            const pdfBtn = problem.statement_available
                                ? `<a class="icon-btn" href="/problems/${encodeURIComponent(
                                      problem.slug
                                  )}/download" title="Download statement" onclick="event.stopPropagation()">PDF</a>`
                                : "";
                            const savedAs = problem.completed
                                ? `<span class="saved-as">Saved as ${escapeHtml(
                                      problem.files[0]
                                  )}</span>`
                                : "";
                            return `
                                        <li class="problem-item ${
                                            problem.completed ? "is-complete" : ""
                                        }" id="p-${escapeHtml(problem.slug)}">
                                            <details>
                                                <summary>
                                                    <span class="status-dot ${
                                                        problem.completed ? "complete" : "pending"
                                                    }"></span>
                                                    <span class="problem-name">${escapeHtml(
                                                        problem.name
                                                    )}</span>
                                                    ${pdfBtn}
                                                </summary>
                                                <div class="problem-body">
                                                    <form method="post" action="/problems/${encodeURIComponent(
                                                        problem.slug
                                                    )}/submit">
                                                        <textarea name="message" rows="10" placeholder="Paste your solution for ${escapeHtml(
                                                            problem.name
                                                        )}…">${escapeHtml(
                                problem.solution_text
                            )}</textarea>
                                                        <div class="form-row">
                                                            <button type="submit">${
                                                                problem.completed
                                                                    ? "Update solution"
                                                                    : "Save solution"
                                                            }</button>
                                                            ${savedAs}
                                                        </div>
                                                    </form>
                                                </div>
                                            </details>
                                        </li>`;
                        })
                        .join("");
                    return `
                            <div class="outline-section">
                                <h3 class="outline-h2">${escapeHtml(section.title)}</h3>
                                <ul class="problem-list">${items}
                                </ul>
                            </div>`;
                })
                .join("");
            return `
                    <section class="outline-block">
                        <h2 class="outline-h1">${escapeHtml(heading.title)}</h2>${sections}
                    </section>`;
        })
        .join("");

    const body =
        checklist.length > 0
            ? `<div class="outline">${blocks}
            </div>`
            : `<div class="empty">
                ${
                    manifestExists
                        ? "Your <code>problems.md</code> has no headings or problems yet."
                        : "Create <code>problems.md</code> with <strong>#</strong>, <strong>##</strong>, and bullet lists to seed your checklist."
                }
            </div>`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>Problem Tracker</title>
    <link rel="stylesheet" href="/static/style.css">
</head>
<body>
    <main class="board">
        <header class="board-header">
            <h1>Problem Tracker</h1>
            <div class="stat-pill" title="Solved / Total">
                ${stats.completed} / ${stats.total}
            </div>
        </header>
        ${body}
    </main>
</body>
</html>`;
}

function send(res, status, body, headers = {}) {
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
    res.end(body);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

function parseFormUrlEncoded(body) {
    const params = new URLSearchParams(body);
    const out = {};
    for (const [k, v] of params) out[k] = v;
    return out;
}

function safeJoin(dir, name) {
    const resolved = path.resolve(dir, name);
    if (!resolved.startsWith(path.resolve(dir) + path.sep) && resolved !== path.resolve(dir)) {
        return null;
    }
    return resolved;
}

function serveStatic(res, urlPath) {
    const rel = urlPath.replace(/^\/static\//, "");
    const full = safeJoin(STATIC_DIR, rel);
    if (!full) return send(res, 403, "Forbidden");
    fs.stat(full, (err, st) => {
        if (err || !st.isFile()) return send(res, 404, "Not found");
        const type = MIME[path.extname(full).toLowerCase()] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": type, "Content-Length": st.size });
        fs.createReadStream(full).pipe(res);
    });
}

module.exports = async (req, res) => {
    try {
        const u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
        const pathname = u.pathname;

        if (req.method === "GET" && pathname === "/") {
            const { outline, stats } = await buildChecklist();
            const html = renderIndex(outline, stats, fs.existsSync(PROBLEMS_MANIFEST));
            return send(res, 200, html, { "Content-Type": "text/html; charset=utf-8" });
        }

        if (req.method === "GET" && pathname.startsWith("/static/")) {
            return serveStatic(res, pathname);
        }

        const submitMatch = pathname.match(/^\/problems\/([^/]+)\/submit$/);
        if (submitMatch && req.method === "POST") {
            const slug = normalizeProblemName(decodeURIComponent(submitMatch[1]));
            const canonical = problemIndex()[slug];
            if (!canonical) return send(res, 404, "Not found");
            const body = await readBody(req);
            const form = parseFormUrlEncoded(body);
            const text = (form.message || "").trim();
            const blobKey = `${BLOB_PREFIX}${canonical}.txt`;
            if (!text) {
                try {
                    const { blobs } = await list({ prefix: blobKey });
                    for (const b of blobs) {
                        if (b.pathname === blobKey) await del(b.url);
                    }
                } catch (err) {
                    console.error("Blob delete failed:", err);
                }
            } else {
                await put(blobKey, text, {
                    access: "public",
                    addRandomSuffix: false,
                    allowOverwrite: true,
                    contentType: "text/plain; charset=utf-8",
                });
            }
            res.writeHead(302, { Location: `/#p-${slug}` });
            return res.end();
        }

        const downloadMatch = pathname.match(/^\/problems\/([^/]+)\/download$/);
        if (downloadMatch && req.method === "GET") {
            const slug = normalizeProblemName(decodeURIComponent(downloadMatch[1]));
            const filePath = buildStatementLookup()[slug];
            if (!filePath || !fs.existsSync(filePath)) return send(res, 404, "Not found");
            const name = path.basename(filePath);
            const type = MIME[path.extname(name).toLowerCase()] || "application/octet-stream";
            const st = fs.statSync(filePath);
            res.writeHead(200, {
                "Content-Type": type,
                "Content-Length": st.size,
                "Content-Disposition": `attachment; filename="${name}"`,
            });
            return fs.createReadStream(filePath).pipe(res);
        }

        send(res, 404, "Not found");
    } catch (err) {
        console.error(err);
        send(res, 500, "Server error");
    }
};
