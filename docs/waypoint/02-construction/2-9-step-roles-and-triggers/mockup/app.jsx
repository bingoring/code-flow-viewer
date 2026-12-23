// 2-9 mockup. ?flow=a|b &step=<id> &reach=next|whole|both &full=1 &legend=1 &other=1 &open=<group id> &fit=1 &noline=1
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import "../../../../../src/web/app.css";
import { FlowScreenView } from "../../../../../src/web/flow/FlowScreen";
import { DATA, Q } from "./data.mjs";
import "./polish.css";

// The answers of the server, from the mock data.
window.fetch = async (url) => {
  const q = new URL(url, location.href).searchParams;
  const file = DATA.code[`${q.get("repo")}:${q.get("path")}`];
  if (!file) return Response.json({ error: "not_in_flow" }, { status: 404 });
  const from = Number(q.get("from")), to = Math.min(Number(q.get("to")), file.totalLines);
  return Response.json({ ...file, from, lines: file.lines.slice(from - 1, to) });
};

const press = (selector) => document.querySelector(selector)?.click();
function Screen() {
  // Chosen after the first look, so the camera follows it like a press on a card (R163).
  useEffect(() => {
    setTimeout(() => {
      if (Q.has("other")) [...document.querySelectorAll(".flow-header button")].find((b) => b.textContent.startsWith("다른 진입"))?.click();
      if (Q.has("open")) press(`[data-key="card:${Q.get("open")}"]`);
      if (Q.has("step")) setTimeout(() => press(`[data-key="card:${Q.get("step")}"], [data-key="child:${Q.get("step")}"]`), 60);
      if (Q.has("fit")) setTimeout(() => press('.zoom-button[aria-label="전체 보기"]'), 400);
      if (Q.has("full")) setTimeout(() => press(".tool"), 400);
      if (Q.has("legend")) setTimeout(() => [...document.querySelectorAll(".flow-header button")].find((b) => b.textContent === "표시 설명")?.click(), 600);
    }, 150);
  }, []);
  const { graph, run, status, view } = DATA;
  return <FlowScreenView state={{ kind: "ok", graph, run }} extras={{ run, codeStatus: status, sessionView: view, latest: null }} onRetry={() => {}} onRetryPart={() => {}} />;
}

createRoot(document.getElementById("root")).render(<Screen />);
