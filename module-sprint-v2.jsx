import { useState, useEffect, useRef } from "react";
import {
  Upload, X, Play, Clock, BookOpen, ListChecks, Sparkles, MessageCircle,
  Search, ChevronRight, Check, XCircle, RotateCcw, Send, Flag, Trash2,
  Loader2, AlertCircle,
} from "lucide-react";

const SUBJECTS = ["Physics", "Chemistry", "Maths", "Biology"];
const SUBJECT_KEY = { Physics: "physics", Chemistry: "chem", Maths: "maths", Biology: "biology" };
const TIMER_PRESETS = [60, 90, 120, 180];

function uid() {
  return Math.random().toString(36).slice(2, 10);
}
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function fmtTime(s) {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

async function storageGet(key, fallback) {
  try {
    const res = await window.storage.get(key, false);
    if (!res || res.value == null) return fallback;
    return JSON.parse(res.value);
  } catch {
    return fallback;
  }
}
async function storageSet(key, value) {
  try {
    await window.storage.set(key, JSON.stringify(value), false);
  } catch {
    // best-effort persistence; ignore failures
  }
}

const MCQ_PROMPT = `You are looking at a photo of a page from a JEE/NEET study module. Find every multiple-choice question on this page that you can read clearly enough to be confident about.

For each one, identify:
- subject: one of "Physics", "Chemistry", "Maths", "Biology" (infer from context if not labeled)
- topic: a short 2-4 word topic name (e.g. "Newton's Laws", "Chemical Bonding")
- question: the full question text
- options: an object with keys A, B, C, D mapped to the option text
- correctAnswer: "A", "B", "C", or "D" if an answer key or marked answer is visible on the page, otherwise null

Respond with ONLY a JSON array, no other text, no markdown fences: [{"subject":"...","topic":"...","question":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"correctAnswer":"A"}]

If you can't confidently read any complete MCQs on this page, respond with exactly: []`;

const FORMULA_PROMPT = `You are looking at a photo of a page from a JEE/NEET study module. Find every formula or key equation on this page.

For each one, identify:
- subject: one of "Physics", "Chemistry", "Maths", "Biology"
- topic: a short 2-4 word topic name
- formula: the formula itself, in plain text notation (e.g. "v^2 = u^2 + 2as", not LaTeX)
- description: a short one-line description of what it's for

Respond with ONLY a JSON array, no other text, no markdown fences: [{"subject":"...","topic":"...","formula":"...","description":"..."}]

If you can't confidently read any formulas on this page, respond with exactly: []`;

async function claudeCall(messages, system, maxTokens = 1024) {
  const body = { model: "claude-sonnet-4-6", max_tokens: maxTokens, messages };
  if (system) body.system = system;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("API error " + res.status);
  const data = await res.json();
  const block = (data.content || []).find((b) => b.type === "text");
  return block ? block.text : "";
}

function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      const match = /^data:(.+);base64,(.*)$/.exec(result);
      if (!match) return reject(new Error("bad file"));
      resolve({ id: uid(), name: file.name, mediaType: match[1], base64: match[2], previewUrl: result });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function extractFromImages(images, prompt, onProgress) {
  const collected = [];
  for (let i = 0; i < images.length; i++) {
    onProgress?.(i + 1, images.length);
    const img = images[i];
    try {
      const text = await claudeCall(
        [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: img.mediaType, data: img.base64 } },
              { type: "text", text: prompt },
            ],
          },
        ],
        undefined,
        2000
      );
      const cleaned = text.replace(/```json|```/g, "").trim();
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) {
        parsed.forEach((q) => collected.push({ ...q, sourceImage: img.name }));
      }
    } catch {
      continue;
    }
  }
  return collected;
}

function computeStats(attempts) {
  const bySubject = {};
  SUBJECTS.forEach((s) => (bySubject[s] = { attempted: 0, correct: 0 }));
  const latestByQ = {};
  attempts.forEach((a) => {
    latestByQ[a.questionId] = a;
  });
  Object.values(latestByQ).forEach((a) => {
    if (a.isCorrect === null || a.isCorrect === undefined) return;
    if (!bySubject[a.subject]) bySubject[a.subject] = { attempted: 0, correct: 0 };
    bySubject[a.subject].attempted++;
    if (a.isCorrect) bySubject[a.subject].correct++;
  });
  const topicMiss = {};
  attempts.forEach((a) => {
    if (a.isCorrect === false && a.topic) topicMiss[a.topic] = (topicMiss[a.topic] || 0) + 1;
  });
  const weakTopics = Object.entries(topicMiss)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([t]) => t);
  const mistakeQuestionIds = new Set(
    Object.values(latestByQ)
      .filter((a) => a.isCorrect === false)
      .map((a) => a.questionId)
  );
  return { bySubject, weakTopics, mistakeQuestionIds };
}

function buildStatsContext(stats) {
  const lines = SUBJECTS.map((s) => {
    const d = stats.bySubject[s] || { attempted: 0, correct: 0 };
    if (!d.attempted) return `${s}: no practice yet`;
    return `${s}: ${d.correct}/${d.attempted} correct (${Math.round((d.correct / d.attempted) * 100)}%)`;
  });
  const weak = stats.weakTopics.length ? `Weakest topics recently: ${stats.weakTopics.join(", ")}.` : "";
  return lines.join("\n") + (weak ? "\n" + weak : "");
}

function ImageDropzone({ images, setImages, label, hint }) {
  const inputRef = useRef(null);
  const [dragActive, setDragActive] = useState(false);

  async function handleFiles(fileList) {
    const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    const read = await Promise.all(files.map(readImageFile));
    setImages((prev) => [...prev, ...read]);
  }

  return (
    <>
      <div
        className={"dropzone" + (dragActive ? " drag" : "")}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          handleFiles(e.dataTransfer.files);
        }}
      >
        <Upload size={22} color="var(--ink-soft)" />
        <h2>{label}</h2>
        <p>{hint}</p>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {images.length > 0 && (
        <div className="thumb-grid">
          {images.map((img) => (
            <div className="thumb" key={img.id}>
              <img src={img.previewUrl} alt={img.name} />
              <button onClick={() => setImages((prev) => prev.filter((i) => i.id !== img.id))}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function PracticeTab({ questions, setQuestions, timerSeconds, setTimerSeconds, orderMode, setOrderMode, stats, onStartQuiz }) {
  const [images, setImages] = useState([]);
  const [extracting, setExtracting] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");

  const practiceQuestions = questions.filter((q) => q.source !== "ai");

  async function handleExtract() {
    if (!images.length) return;
    setExtracting(true);
    setError("");
    setProgress({ done: 0, total: images.length });
    try {
      const extracted = await extractFromImages(images, MCQ_PROMPT, (done, total) => setProgress({ done, total }));
      if (!extracted.length) {
        setError("Couldn't read any MCQs from those pages. Try clearer, well-lit photos with one page per image.");
      } else {
        const withIds = extracted.map((q) => ({ ...q, id: uid(), source: "upload", createdAt: Date.now() }));
        setQuestions((qs) => [...qs, ...withIds]);
        setImages([]);
      }
    } catch {
      setError("Something went wrong reading those pages. Try again.");
    } finally {
      setExtracting(false);
      setProgress(null);
    }
  }

  function removeQuestion(id) {
    setQuestions((qs) => qs.filter((q) => q.id !== id));
  }

  function buildQueue() {
    let list = [...practiceQuestions];
    if (orderMode === "shuffle") list = shuffle(list);
    else if (orderMode === "weakest") {
      list.sort((a, b) => {
        const am = stats.mistakeQuestionIds.has(a.id) ? 0 : 1;
        const bm = stats.mistakeQuestionIds.has(b.id) ? 0 : 1;
        return am - bm;
      });
    } else {
      list.sort((a, b) => a.subject.localeCompare(b.subject));
    }
    return list;
  }

  const bySubject = {};
  practiceQuestions.forEach((q) => {
    (bySubject[q.subject] ||= []).push(q);
  });

  return (
    <div className="card">
      <ImageDropzone
        images={images}
        setImages={setImages}
        label="Upload pages"
        hint="Drop photos here, or click to browse — mix Physics, Chemistry, Maths and Biology pages freely"
      />
      {images.length > 0 && (
        <button className="btn btn-primary" style={{ marginTop: 14 }} disabled={extracting} onClick={handleExtract}>
          {extracting ? (
            <>
              <Loader2 size={15} className="spin" /> Reading {progress?.done}/{progress?.total}…
            </>
          ) : (
            <>Extract questions</>
          )}
        </button>
      )}
      {error && (
        <div className="error-banner" style={{ marginTop: 14 }}>
          <AlertCircle size={16} /> {error}
        </div>
      )}

      {practiceQuestions.length > 0 && (
        <div className="setup-panel">
          <div className="subject-summary">
            {SUBJECTS.map((s) => (
              <div className="pill" key={s}>
                <span className={"sub-chip sub-" + SUBJECT_KEY[s]}>{s}</span>
                <div className="count">{bySubject[s]?.length || 0}</div>
              </div>
            ))}
          </div>

          <div style={{ maxHeight: 320, overflowY: "auto", marginBottom: 16 }}>
            {practiceQuestions.map((q) => (
              <div className="qcard" key={q.id}>
                <div className="qcard-head">
                  <span className={"sub-chip sub-" + SUBJECT_KEY[q.subject]}>{q.subject}</span>
                  <button className="icon-btn" onClick={() => removeQuestion(q.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
                <div className="qtext">{q.question}</div>
              </div>
            ))}
          </div>

          <div className="setup-row">
            <span className="label">
              <Clock size={14} style={{ marginRight: 6 }} /> Time per question
            </span>
            <div className="chip-group">
              {TIMER_PRESETS.map((t) => (
                <button key={t} className={"chip" + (timerSeconds === t ? " active" : "")} onClick={() => setTimerSeconds(t)}>
                  {fmtTime(t)}
                </button>
              ))}
            </div>
          </div>
          <div className="setup-row">
            <span className="label">Order</span>
            <div className="chip-group">
              <button className={"chip" + (orderMode === "subject" ? " active" : "")} onClick={() => setOrderMode("subject")}>
                By subject
              </button>
              <button className={"chip" + (orderMode === "shuffle" ? " active" : "")} onClick={() => setOrderMode("shuffle")}>
                Shuffled
              </button>
              <button className={"chip" + (orderMode === "weakest" ? " active" : "")} onClick={() => setOrderMode("weakest")}>
                Weakest first
              </button>
            </div>
          </div>

          <button className="btn btn-primary" onClick={() => onStartQuiz(buildQueue(), "practice")}>
            <Play size={15} /> Start quiz — {practiceQuestions.length} questions
          </button>
        </div>
      )}

      {practiceQuestions.length === 0 && images.length === 0 && (
        <div className="empty-note">
          <ListChecks size={26} /> Upload photos of your module pages to get started.
        </div>
      )}
    </div>
  );
}

function MistakeNotebookTab({ attempts, onRetry, onAskDoubt }) {
  const latestByQ = {};
  attempts.forEach((a) => {
    latestByQ[a.questionId] = a;
  });
  const mistakes = Object.values(latestByQ).filter((a) => a.isCorrect === false);

  if (!mistakes.length) {
    return (
      <div className="card">
        <div className="empty-note">
          <Flag size={26} /> No open mistakes right now — anything you get wrong in practice lands here for review.
        </div>
      </div>
    );
  }

  const grouped = {};
  mistakes.forEach((m) => {
    (grouped[m.subject] ||= []).push(m);
  });

  return (
    <div className="card">
      <div className="lib-toolbar">
        <span style={{ fontFamily: "'Lexend',sans-serif", fontWeight: 600, fontSize: 14 }}>{mistakes.length} to review</span>
        <button className="btn btn-primary" onClick={() => onRetry(mistakes)}>
          <RotateCcw size={14} /> Retry all
        </button>
      </div>
      {Object.entries(grouped).map(([subject, items]) => (
        <div key={subject}>
          <div className="formula-group-title">
            <span className={"sub-chip sub-" + SUBJECT_KEY[subject]}>{subject}</span> {items.length}
          </div>
          {items.map((m) => (
            <div className="review-item" key={m.questionId}>
              <div className="rq">{m.question}</div>
              <div className="status-row">
                <span className="status-icon-bad">
                  <XCircle size={13} /> Your answer: {m.chosenAnswer || "skipped"}
                </span>
                <span className="status-icon-ok">
                  <Check size={13} /> Correct: {m.correctAnswer}
                </span>
              </div>
              <button className="icon-btn" style={{ marginTop: 8 }} onClick={() => onAskDoubt(m)}>
                <MessageCircle size={13} /> Ask Doubt Desk
              </button>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function FormulaBankTab({ formulas, setFormulas }) {
  const [images, setImages] = useState([]);
  const [extracting, setExtracting] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  async function handleExtract() {
    if (!images.length) return;
    setExtracting(true);
    setError("");
    setProgress({ done: 0, total: images.length });
    try {
      const extracted = await extractFromImages(images, FORMULA_PROMPT, (d, t) => setProgress({ done: d, total: t }));
      if (!extracted.length) {
        setError("Couldn't read any formulas from those pages. Try clearer, well-lit photos.");
      } else {
        const withIds = extracted.map((f) => ({ ...f, id: uid(), createdAt: Date.now() }));
        setFormulas((fs) => [...fs, ...withIds]);
        setImages([]);
      }
    } catch {
      setError("Something went wrong reading those pages. Try again.");
    } finally {
      setExtracting(false);
      setProgress(null);
    }
  }

  const filtered = formulas.filter((f) => {
    const q = query.toLowerCase();
    return !q || f.formula?.toLowerCase().includes(q) || f.topic?.toLowerCase().includes(q) || f.description?.toLowerCase().includes(q);
  });
  const grouped = {};
  filtered.forEach((f) => {
    (grouped[f.subject] ||= []).push(f);
  });

  return (
    <div className="card">
      <ImageDropzone images={images} setImages={setImages} label="Upload formula pages" hint="Drop photos of formula sheets or module pages" />
      {images.length > 0 && (
        <button className="btn btn-primary" style={{ marginTop: 14 }} disabled={extracting} onClick={handleExtract}>
          {extracting ? (
            <>
              <Loader2 size={15} className="spin" /> Reading {progress?.done}/{progress?.total}…
            </>
          ) : (
            "Extract formulas"
          )}
        </button>
      )}
      {error && (
        <div className="error-banner" style={{ marginTop: 14 }}>
          <AlertCircle size={16} /> {error}
        </div>
      )}

      {formulas.length > 0 && (
        <div className="setup-panel">
          <div className="search-bar">
            <Search size={15} color="var(--ink-faint)" />
            <input placeholder="Search formulas…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {Object.entries(grouped).map(([subject, items]) => (
            <div key={subject}>
              <div className="formula-group-title">
                <span className={"sub-chip sub-" + SUBJECT_KEY[subject]}>{subject}</span>
              </div>
              {items.map((f) => (
                <div className="formula-card" key={f.id}>
                  <div className="formula-topic">{f.topic}</div>
                  <div className="formula-expr">{f.formula}</div>
                  {f.description && <div className="formula-desc">{f.description}</div>}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TestGeneratorTab({ genState, onGenerate }) {
  const { subject, setSubject, topic, setTopic, difficulty, setDifficulty, count, setCount, generating, error } = genState;
  return (
    <div className="card">
      <div className="setup-row">
        <span className="label">Subject</span>
        <div className="chip-group">
          {SUBJECTS.map((s) => (
            <button key={s} className={"chip" + (subject === s ? " active" : "")} onClick={() => setSubject(s)}>
              {s}
            </button>
          ))}
        </div>
      </div>
      <label className="field-label">Focus topic (optional)</label>
      <input
        className="field-input"
        placeholder="e.g. Rotational motion, Equilibrium…"
        value={topic}
        onChange={(e) => setTopic(e.target.value)}
      />
      <div className="setup-row">
        <span className="label">Difficulty</span>
        <div className="chip-group">
          {["Easy", "Medium", "Hard"].map((d) => (
            <button key={d} className={"chip" + (difficulty === d ? " active" : "")} onClick={() => setDifficulty(d)}>
              {d}
            </button>
          ))}
        </div>
      </div>
      <div className="setup-row">
        <span className="label">Questions</span>
        <div className="chip-group">
          {[5, 10, 15, 20].map((c) => (
            <button key={c} className={"chip" + (count === c ? " active" : "")} onClick={() => setCount(c)}>
              {c}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div className="error-banner" style={{ marginTop: 8 }}>
          <AlertCircle size={16} /> {error}
        </div>
      )}
      <button className="btn btn-primary" style={{ marginTop: 16 }} disabled={generating} onClick={onGenerate}>
        {generating ? (
          <>
            <Loader2 size={15} className="spin" /> Setting the paper…
          </>
        ) : (
          <>
            <Sparkles size={15} /> Generate test
          </>
        )}
      </button>
    </div>
  );
}

function QuizRunner({ queue, timerSeconds, onComplete, onExit }) {
  const [idx, setIdx] = useState(0);
  const [selected, setSelected] = useState(null);
  const [timeLeft, setTimeLeft] = useState(timerSeconds);
  const resultsRef = useRef([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;

  const current = queue[idx];

  // Reset the clock whenever we move to a new question.
  useEffect(() => {
    setTimeLeft(timerSeconds);
    setSelected(null);
  }, [idx, timerSeconds]);

  // Tick the clock down once a second; auto-advance (as a skip) at zero.
  useEffect(() => {
    if (timeLeft <= 0) {
      advance(null);
      return;
    }
    const t = setTimeout(() => setTimeLeft((v) => v - 1), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft]);

  function advance(choice) {
    const q = queueRef.current[idx];
    const isCorrect = q.correctAnswer ? choice === q.correctAnswer : null;
    const entry = {
      questionId: q.id,
      subject: q.subject,
      topic: q.topic,
      question: q.question,
      options: q.options,
      chosenAnswer: choice,
      correctAnswer: q.correctAnswer,
      isCorrect,
      timestamp: Date.now(),
    };
    const next = [...resultsRef.current, entry];
    resultsRef.current = next;
    if (idx + 1 >= queueRef.current.length) {
      onComplete(next);
    } else {
      setIdx((i) => i + 1);
    }
  }

  if (!current) return null;

  const ratio = timeLeft / timerSeconds;
  const urgent = ratio <= 0.2;

  return (
    <div>
      <div className="quiz-top">
        <span className="quiz-count">
          Question {idx + 1} of {queue.length}
        </span>
        <button className="icon-btn" onClick={onExit}>
          <X size={16} /> End
        </button>
      </div>
      <div className="omr-strip">
        {queue.map((_, i) => (
          <div key={i} className={"omr-tick" + (i <= idx ? " on" : "")} />
        ))}
      </div>
      <div
        className="question-card"
        style={{ boxShadow: `0 0 ${24 * ratio + 4}px ${urgent ? "rgba(239,107,93," : "rgba(242,169,62,"}${(0.15 + 0.25 * ratio).toFixed(2)})` }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className={"sub-chip sub-" + SUBJECT_KEY[current.subject]}>
            {current.subject}
            {current.topic ? ` · ${current.topic}` : ""}
          </span>
          <span className={"timer-readout" + (urgent ? " timer-urgent" : "")}>{fmtTime(timeLeft)}</span>
        </div>
        <div className="qbody">{current.question}</div>
        {Object.entries(current.options || {}).map(([letter, text]) => (
          <button key={letter} className={"option-btn" + (selected === letter ? " selected" : "")} onClick={() => setSelected(letter)}>
            <span className="option-letter">{letter}</span> {text}
          </button>
        ))}
      </div>
      <div className="quiz-footer">
        <span className="quiz-count">{current.correctAnswer ? "" : "No answer key for this one — still counts toward practice"}</span>
        <button className="btn btn-primary" disabled={!selected} onClick={() => advance(selected)}>
          {idx + 1 >= queue.length ? "Finish" : "Next"} <ChevronRight size={15} />
        </button>
      </div>
    </div>
  );
}

function ResultsScreen({ results, origin, onDone, onRetryMistakes, onAskDoubt }) {
  const correct = results.filter((r) => r.isCorrect === true).length;
  const incorrect = results.filter((r) => r.isCorrect === false).length;
  const ungraded = results.filter((r) => r.correctAnswer == null).length;
  const graded = results.length - ungraded;
  const accuracy = graded ? Math.round((correct / graded) * 100) : null;
  const mistakes = results.filter((r) => r.isCorrect === false);

  return (
    <div>
      <div className="results-grid">
        <div className="stat">
          <div className="n" style={{ color: "var(--ok)" }}>
            {correct}
          </div>
          <div className="l">Correct</div>
        </div>
        <div className="stat">
          <div className="n" style={{ color: "var(--danger)" }}>
            {incorrect}
          </div>
          <div className="l">Incorrect</div>
        </div>
        <div className="stat">
          <div className="n">{accuracy != null ? accuracy + "%" : "—"}</div>
          <div className="l">Accuracy</div>
        </div>
      </div>
      <div className="card">
        {results.map((r, i) => (
          <div className="review-item" key={i}>
            <span className={"sub-chip sub-" + SUBJECT_KEY[r.subject]}>{r.subject}</span>
            <div className="rq">{r.question}</div>
            <div className="status-row">
              {r.isCorrect === true && (
                <span className="status-icon-ok">
                  <Check size={13} /> Correct
                </span>
              )}
              {r.isCorrect === false && (
                <span className="status-icon-bad">
                  <XCircle size={13} /> You said {r.chosenAnswer || "nothing"} — correct is {r.correctAnswer}
                </span>
              )}
              {r.isCorrect === null && <span className="status-icon-neutral">No answer key for this one</span>}
              {r.isCorrect === false && (
                <button className="icon-btn" onClick={() => onAskDoubt(r)}>
                  <MessageCircle size={13} /> Ask Doubt Desk
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="quiz-footer" style={{ marginTop: 16 }}>
        <button className="btn btn-ghost" onClick={onDone}>
          Done
        </button>
        {mistakes.length > 0 && origin !== "mistakes" && (
          <button className="btn btn-primary" onClick={() => onRetryMistakes(mistakes)}>
            <RotateCcw size={14} /> Retry {mistakes.length} mistake{mistakes.length > 1 ? "s" : ""}
          </button>
        )}
      </div>
    </div>
  );
}

function DoubtDeskPanel({ open, onClose, messages, onSend, loading, input, setInput }) {
  const scrollRef = useRef(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  return (
    <div className={"doubt-panel" + (open ? " open" : "")}>
      <div className="doubt-header">
        <span style={{ display: "flex", alignItems: "center", gap: 8, fontFamily: "'Lexend',sans-serif", fontWeight: 600 }}>
          <MessageCircle size={16} /> Doubt Desk
        </span>
        <button className="icon-btn" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div className="doubt-messages" ref={scrollRef}>
        {messages.length === 0 && (
          <div className="empty-note" style={{ padding: "30px 10px" }}>
            Ask about a concept, a mistake, or what to revise next — Doubt Desk knows how your practice has been going.
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={"doubt-msg " + m.role}>
            {m.content}
          </div>
        ))}
        {loading && (
          <div className="doubt-msg assistant">
            <Loader2 size={14} className="spin" /> thinking…
          </div>
        )}
      </div>
      <div className="doubt-input-row">
        <input
          className="field-input"
          placeholder="Ask a doubt…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && input.trim()) onSend(input.trim());
          }}
        />
        <button className="icon-btn" onClick={() => input.trim() && onSend(input.trim())}>
          <Send size={16} />
        </button>
      </div>
    </div>
  );
}

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Lexend:wght@500;600;700&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@500;600&display=swap');

.app-root {
  --desk: #1A1512;
  --surface: #221C17;
  --surface-raised: #2C241D;
  --ink: #F3EEE4;
  --ink-soft: #B3A99B;
  --ink-faint: #7A7166;
  --line: #362D24;
  --lamp: #F2A93E;
  --lamp-dim: #C6851F;
  --lamp-soft: #362A14;
  --physics: #6FA8DC; --physics-soft: #1A2733;
  --chem: #4EC9B0; --chem-soft: #142A26;
  --maths: #E8935A; --maths-soft: #2E2015;
  --biology: #C792EA; --biology-soft: #271F2E;
  --ok: #6FCF7A;
  --danger: #EF6B5D; --danger-soft: #2E1712;
  font-family: 'IBM Plex Sans', sans-serif;
  background: var(--desk);
  color: var(--ink);
  min-height: 100%;
  padding: 26px 16px 50px;
  position: relative;
  overflow-x: hidden;
}
.app-root * { box-sizing: border-box; }
.shell { max-width: 780px; margin: 0 auto; position: relative; z-index: 1; }

.masthead { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; padding-bottom: 18px; position: relative; }
.masthead::before {
  content: ""; position: absolute; top: -60px; left: -40px; width: 260px; height: 220px;
  background: radial-gradient(ellipse at top left, rgba(242,169,62,0.22), transparent 70%);
  pointer-events: none; animation: lamp-breathe 5s ease-in-out infinite;
}
@keyframes lamp-breathe { 0%,100% { opacity: 0.75; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .masthead::before { animation: none; } }
.masthead h1 { font-family: 'Lexend', sans-serif; font-weight: 700; font-size: 21px; margin: 0; letter-spacing: -0.01em; }
.masthead .tag { font-family: 'IBM Plex Mono', monospace; font-size: 10.5px; color: var(--ink-faint); letter-spacing: 0.06em; }

.nav-tabs { display: flex; gap: 4px; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 4px; margin-bottom: 20px; }
.nav-tab { flex: 1; text-align: center; padding: 10px 8px; border-radius: 7px; font-family: 'Lexend', sans-serif; font-weight: 600; font-size: 12.5px; cursor: pointer; color: var(--ink-soft); display: flex; align-items: center; justify-content: center; gap: 6px; transition: background .15s, color .15s; }
.nav-tab.active { background: var(--lamp); color: #1A1512; }

.card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 20px; }

.dropzone { border: 1.5px dashed var(--line); border-radius: 10px; padding: 34px 18px; text-align: center; cursor: pointer; background: var(--desk); transition: border-color .15s, background .15s; }
.dropzone.drag { border-color: var(--lamp); background: var(--lamp-soft); }
.dropzone h2 { font-family: 'Lexend', sans-serif; font-size: 14.5px; margin: 10px 0 4px; color: var(--ink); }
.dropzone p { font-size: 12px; color: var(--ink-soft); margin: 0; }

.thumb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(88px,1fr)); gap: 8px; margin-top: 14px; }
.thumb { position: relative; border-radius: 8px; overflow: hidden; border: 1px solid var(--line); aspect-ratio: 3/4; }
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb button { position: absolute; top: 4px; right: 4px; background: rgba(0,0,0,0.6); border: none; color: #fff; border-radius: 50%; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; cursor: pointer; }

.btn { font-family: 'Lexend', sans-serif; font-weight: 600; font-size: 13px; border-radius: 8px; padding: 10px 16px; border: none; cursor: pointer; display: inline-flex; align-items: center; gap: 7px; transition: opacity .15s, transform .1s, background .15s; }
.btn:disabled { opacity: 0.4; cursor: not-allowed; }
.btn:active:not(:disabled) { transform: scale(0.98); }
.btn-primary { background: var(--lamp); color: #1A1512; }
.btn-primary:hover:not(:disabled) { background: var(--lamp-dim); }
.btn-ghost { background: var(--surface); color: var(--ink); border: 1px solid var(--line); }
.btn-ghost:hover { border-color: var(--lamp); }

.error-banner { display: flex; gap: 10px; align-items: flex-start; background: var(--danger-soft); color: var(--danger); border-radius: 8px; padding: 12px 14px; font-size: 12.5px; }

.sub-chip { font-family: 'IBM Plex Mono', monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.03em; padding: 4px 9px; border-radius: 20px; display: inline-flex; align-items: center; text-transform: uppercase; }
.sub-physics { background: var(--physics-soft); color: var(--physics); }
.sub-chem { background: var(--chem-soft); color: var(--chem); }
.sub-maths { background: var(--maths-soft); color: var(--maths); }
.sub-biology { background: var(--biology-soft); color: var(--biology); }

.subject-summary { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
.subject-summary .pill { flex: 1; min-width: 120px; border: 1px solid var(--line); border-radius: 10px; padding: 12px; background: var(--desk); }
.subject-summary .pill .count { font-family: 'Lexend', sans-serif; font-size: 20px; font-weight: 700; margin-top: 4px; }

.qcard { border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 10px; background: var(--desk); }
.qcard-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.qtext { font-size: 13.5px; line-height: 1.5; margin: 0; color: var(--ink); }
.icon-btn { background: none; border: none; cursor: pointer; color: var(--ink-faint); padding: 5px; border-radius: 6px; display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-family: 'IBM Plex Sans', sans-serif; }
.icon-btn:hover { background: var(--surface-raised); color: var(--ink); }

.field-label { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ink-faint); margin-bottom: 4px; display: block; }
.field-input { width: 100%; border: 1px solid var(--line); border-radius: 7px; padding: 9px 11px; font-size: 13px; margin-bottom: 10px; background: var(--desk); color: var(--ink); font-family: 'IBM Plex Sans', sans-serif; }
.field-input::placeholder { color: var(--ink-faint); }

.setup-panel { border-top: 1px dashed var(--line); margin-top: 18px; padding-top: 18px; }
.setup-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; flex-wrap: wrap; gap: 10px; }
.setup-row .label { font-family: 'Lexend', sans-serif; font-size: 12.5px; font-weight: 600; display: flex; align-items: center; }
.chip-group { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { font-family: 'IBM Plex Mono', monospace; font-size: 12px; padding: 7px 12px; border-radius: 7px; border: 1px solid var(--line); background: var(--desk); cursor: pointer; color: var(--ink-soft); }
.chip.active { background: var(--lamp); color: #1A1512; border-color: var(--lamp); }

.quiz-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.quiz-count { font-size: 11.5px; color: var(--ink-soft); }

.omr-strip { display: flex; gap: 3px; margin-bottom: 14px; }
.omr-tick { flex: 1; height: 5px; border-radius: 2px; background: var(--line); }
.omr-tick.on { background: var(--lamp); }

.timer-readout { font-family: 'IBM Plex Mono', monospace; font-size: 24px; font-weight: 600; color: var(--lamp); transition: color .3s; }
.timer-urgent { color: var(--danger); }

.question-card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 22px; margin-bottom: 16px; transition: box-shadow .4s; }
.question-card .qbody { font-size: 16px; line-height: 1.6; margin: 14px 0 20px; white-space: pre-wrap; color: var(--ink); }

.option-btn { display: flex; align-items: center; gap: 12px; width: 100%; text-align: left; border: 1.5px solid var(--line); background: var(--desk); border-radius: 9px; padding: 12px 15px; margin-bottom: 9px; cursor: pointer; font-size: 13px; color: var(--ink); transition: border-color .12s, background .12s; }
.option-btn:hover { border-color: var(--ink-soft); }
.option-btn.selected { border-color: var(--lamp); background: var(--lamp-soft); }
.option-letter { font-family: 'IBM Plex Mono', monospace; font-weight: 600; font-size: 12px; width: 24px; height: 24px; border-radius: 50%; border: 1.5px solid var(--line); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.option-btn.selected .option-letter { background: var(--lamp); color: #1A1512; border-color: var(--lamp); }

.quiz-footer { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }

.results-grid { display: flex; gap: 10px; margin-bottom: 18px; flex-wrap: wrap; }
.stat { flex: 1; min-width: 90px; border: 1px solid var(--line); border-radius: 10px; padding: 14px; background: var(--surface); text-align: center; }
.stat .n { font-family: 'Lexend', sans-serif; font-size: 22px; font-weight: 700; }
.stat .l { font-size: 10.5px; color: var(--ink-faint); text-transform: uppercase; letter-spacing: 0.04em; }

.review-item { border: 1px solid var(--line); border-radius: 9px; padding: 13px 15px; margin-bottom: 9px; background: var(--desk); }
.review-item .rq { font-size: 13px; margin: 6px 0 8px; color: var(--ink); }
.status-row { display: flex; align-items: center; gap: 10px; font-size: 11.5px; flex-wrap: wrap; }
.status-icon-ok { color: var(--ok); display: flex; align-items: center; gap: 4px; }
.status-icon-bad { color: var(--danger); display: flex; align-items: center; gap: 4px; }
.status-icon-neutral { color: var(--ink-faint); }

.empty-note { font-size: 12.5px; color: var(--ink-faint); text-align: center; padding: 36px 10px; display: flex; flex-direction: column; align-items: center; gap: 10px; }

.search-bar { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 9px; padding: 10px 13px; background: var(--desk); margin-bottom: 14px; }
.search-bar input { border: none; outline: none; font-size: 13px; flex: 1; background: transparent; color: var(--ink); }
.search-bar input::placeholder { color: var(--ink-faint); }

.lib-toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; flex-wrap: wrap; gap: 10px; }

.formula-group-title { font-family: 'Lexend', sans-serif; font-size: 12.5px; font-weight: 700; margin: 18px 0 10px; display: flex; align-items: center; gap: 7px; color: var(--ink-soft); }
.formula-group-title:first-child { margin-top: 0; }

.formula-card { border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; margin-bottom: 10px; background: var(--desk); }
.formula-topic { font-family: 'Lexend', sans-serif; font-weight: 600; font-size: 13px; color: var(--ink); }
.formula-expr { font-family: 'IBM Plex Mono', monospace; font-size: 14.5px; background: var(--surface); border-radius: 7px; padding: 9px 12px; margin: 9px 0; color: var(--lamp); overflow-x: auto; white-space: nowrap; }
.formula-desc { font-size: 12px; color: var(--ink-soft); }

.site-footer { margin-top: 30px; padding-top: 16px; border-top: 1px solid var(--line); display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; }
.site-footer .made-by { font-family: 'Lexend', sans-serif; font-size: 12px; font-weight: 600; color: var(--ink); }
.site-footer .credits { font-family: 'IBM Plex Mono', monospace; font-size: 10px; letter-spacing: 0.05em; color: var(--ink-faint); }

.spin { animation: spin 0.9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

.doubt-panel { position: fixed; top: 0; right: 0; height: 100%; width: 340px; background: var(--surface); border-left: 1px solid var(--line); transform: translateX(100%); transition: transform .25s ease; z-index: 50; display: flex; flex-direction: column; }
.doubt-panel.open { transform: translateX(0); }
.doubt-header { display: flex; justify-content: space-between; align-items: center; padding: 16px 18px; border-bottom: 1px solid var(--line); color: var(--ink); }
.doubt-messages { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.doubt-msg { font-size: 13px; line-height: 1.5; padding: 10px 13px; border-radius: 10px; max-width: 90%; white-space: pre-wrap; }
.doubt-msg.user { align-self: flex-end; background: var(--lamp-soft); color: var(--ink); }
.doubt-msg.assistant { align-self: flex-start; background: var(--desk); color: var(--ink); border: 1px solid var(--line); }
.doubt-input-row { display: flex; gap: 8px; padding: 14px; border-top: 1px solid var(--line); align-items: center; }
.doubt-input-row .field-input { margin-bottom: 0; }

@media (max-width: 720px) { .doubt-panel { width: 100%; } }
@media (max-width: 480px) {
  .question-card { padding: 16px; }
  .timer-readout { font-size: 20px; }
  .nav-tab span.full { display: none; }
}
`;

export default function ModuleSprintApp() {
  const [tab, setTab] = useState("practice");
  const [mode, setMode] = useState("browse");
  const [loaded, setLoaded] = useState(false);

  const [questions, setQuestions] = useState([]);
  const [formulas, setFormulas] = useState([]);
  const [attempts, setAttempts] = useState([]);

  const [timerSeconds, setTimerSeconds] = useState(90);
  const [orderMode, setOrderMode] = useState("subject");

  const [activeQueue, setActiveQueue] = useState([]);
  const [sessionOrigin, setSessionOrigin] = useState("practice");
  const [sessionResults, setSessionResults] = useState([]);

  const [doubtOpen, setDoubtOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);

  const [genSubject, setGenSubject] = useState("Physics");
  const [genTopic, setGenTopic] = useState("");
  const [genDifficulty, setGenDifficulty] = useState("Medium");
  const [genCount, setGenCount] = useState(10);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState("");

  useEffect(() => {
    (async () => {
      const [q, f, a, c, s] = await Promise.all([
        storageGet("ms_questions", []),
        storageGet("ms_formulas", []),
        storageGet("ms_attempts", []),
        storageGet("ms_chat", []),
        storageGet("ms_settings", { timerSeconds: 90, orderMode: "subject" }),
      ]);
      setQuestions(q);
      setFormulas(f);
      setAttempts(a);
      setChatMessages(c);
      setTimerSeconds(s.timerSeconds || 90);
      setOrderMode(s.orderMode || "subject");
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (loaded) storageSet("ms_questions", questions);
  }, [questions, loaded]);
  useEffect(() => {
    if (loaded) storageSet("ms_formulas", formulas);
  }, [formulas, loaded]);
  useEffect(() => {
    if (loaded) storageSet("ms_attempts", attempts.slice(-500));
  }, [attempts, loaded]);
  useEffect(() => {
    if (loaded) storageSet("ms_chat", chatMessages.slice(-50));
  }, [chatMessages, loaded]);
  useEffect(() => {
    if (loaded) storageSet("ms_settings", { timerSeconds, orderMode });
  }, [timerSeconds, orderMode, loaded]);

  const stats = computeStats(attempts);

  function startQuiz(queue, origin) {
    if (!queue.length) return;
    setActiveQueue(queue);
    setSessionOrigin(origin);
    setMode("quiz");
  }

  function completeQuiz(results) {
    setAttempts((a) => [...a, ...results]);
    setSessionResults(results);
    setMode("results");
  }

  function retryMistakes(mistakeEntries) {
    const queue = mistakeEntries.map((e) => ({
      id: e.questionId,
      subject: e.subject,
      topic: e.topic,
      question: e.question,
      options: e.options,
      correctAnswer: e.correctAnswer,
    }));
    startQuiz(queue, "mistakes");
  }

  function askDoubt(entry) {
    const prefill = `I got this wrong: "${entry.question}" — I answered ${entry.chosenAnswer || "nothing"}, the correct answer is ${entry.correctAnswer}. Can you explain why?`;
    setChatInput(prefill);
    setDoubtOpen(true);
  }

  async function sendChat(text) {
    const userMsg = { role: "user", content: text, id: uid() };
    const nextMsgs = [...chatMessages, userMsg];
    setChatMessages(nextMsgs);
    setChatInput("");
    setChatLoading(true);
    try {
      const system = `You are "Doubt Desk," a calm, encouraging JEE/NEET study tutor built into this student's practice app. Here is their recent performance:\n${buildStatsContext(
        stats
      )}\nUse this context only when it's relevant to what they ask — don't recite stats unprompted. Keep explanations clear and exam-focused. Write formulas in plain text (e.g. v^2 = u^2 + 2as), never LaTeX.`;
      const apiMessages = nextMsgs.slice(-20).map((m) => ({ role: m.role, content: m.content }));
      const reply = await claudeCall(apiMessages, system, 1024);
      setChatMessages((m) => [...m, { role: "assistant", content: reply, id: uid() }]);
    } catch {
      setChatMessages((m) => [...m, { role: "assistant", content: "Couldn't reach the tutor just now — try again in a moment.", id: uid() }]);
    } finally {
      setChatLoading(false);
    }
  }

  async function handleGenerate() {
    setGenerating(true);
    setGenError("");
    try {
      const prompt = `Generate ${genCount} original ${genDifficulty}-difficulty multiple-choice questions for JEE/NEET aspirants on the subject ${genSubject}${
        genTopic ? `, focused on "${genTopic}"` : ""
      }.\nRespond ONLY with a JSON array, no commentary: [{"subject":"${genSubject}","topic":"short topic name","question":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"correctAnswer":"A"}]`;
      const text = await claudeCall([{ role: "user", content: prompt }], "You are an expert JEE/NEET question setter. Respond with valid JSON only.", 4000);
      const cleaned = text.replace(/```json|```/g, "").trim();
      const parsed = JSON.parse(cleaned);
      const withIds = parsed.map((q) => ({ ...q, id: uid(), source: "ai", createdAt: Date.now() }));
      setQuestions((qs) => [...qs, ...withIds]);
      startQuiz(withIds, "generator");
    } catch {
      setGenError("Couldn't generate that test — try again, or fewer questions.");
    } finally {
      setGenerating(false);
    }
  }

  const genState = {
    subject: genSubject,
    setSubject: setGenSubject,
    topic: genTopic,
    setTopic: setGenTopic,
    difficulty: genDifficulty,
    setDifficulty: setGenDifficulty,
    count: genCount,
    setCount: setGenCount,
    generating,
    error: genError,
  };

  return (
    <div className="app-root">
      <style>{CSS}</style>
      <div className="shell">
        <div className="masthead">
          <div>
            <h1>Module Sprint</h1>
            <span className="tag">JEE / NEET PREP</span>
          </div>
          <button className="btn btn-ghost" onClick={() => setDoubtOpen((o) => !o)}>
            <MessageCircle size={15} /> Doubt Desk
          </button>
        </div>

        {mode === "browse" && (
          <>
            <div className="nav-tabs">
              <div className={"nav-tab" + (tab === "practice" ? " active" : "")} onClick={() => setTab("practice")}>
                <ListChecks size={15} /> <span className="full">Practice</span>
              </div>
              <div className={"nav-tab" + (tab === "mistakes" ? " active" : "")} onClick={() => setTab("mistakes")}>
                <Flag size={15} /> <span className="full">Mistakes</span>
              </div>
              <div className={"nav-tab" + (tab === "formulas" ? " active" : "")} onClick={() => setTab("formulas")}>
                <BookOpen size={15} /> <span className="full">Formulas</span>
              </div>
              <div className={"nav-tab" + (tab === "generator" ? " active" : "")} onClick={() => setTab("generator")}>
                <Sparkles size={15} /> <span className="full">Generate</span>
              </div>
            </div>
            {tab === "practice" && (
              <PracticeTab
                questions={questions}
                setQuestions={setQuestions}
                timerSeconds={timerSeconds}
                setTimerSeconds={setTimerSeconds}
                orderMode={orderMode}
                setOrderMode={setOrderMode}
                stats={stats}
                onStartQuiz={startQuiz}
              />
            )}
            {tab === "mistakes" && <MistakeNotebookTab attempts={attempts} onRetry={retryMistakes} onAskDoubt={askDoubt} />}
            {tab === "formulas" && <FormulaBankTab formulas={formulas} setFormulas={setFormulas} />}
            {tab === "generator" && <TestGeneratorTab genState={genState} onGenerate={handleGenerate} />}
          </>
        )}

        {mode === "quiz" && (
          <QuizRunner queue={activeQueue} timerSeconds={timerSeconds} onComplete={completeQuiz} onExit={() => setMode("browse")} />
        )}
        {mode === "results" && (
          <ResultsScreen results={sessionResults} origin={sessionOrigin} onDone={() => setMode("browse")} onRetryMistakes={retryMistakes} onAskDoubt={askDoubt} />
        )}

        <footer className="site-footer">
          <span className="made-by">Made by Abhigyan Dash</span>
          <span className="credits">Coded with Claude</span>
        </footer>
      </div>

      <DoubtDeskPanel
        open={doubtOpen}
        onClose={() => setDoubtOpen(false)}
        messages={chatMessages}
        onSend={sendChat}
        loading={chatLoading}
        input={chatInput}
        setInput={setChatInput}
      />
    </div>
  );
}
