// 2-13 mockup. ?split=off|gap|head &same=1 &other=1 &fit=1 &step=<id>
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import "../../../../../src/web/app.css";
import { FlowScreenView } from "../../../../../src/web/flow/FlowScreen";
import { CODE } from "./code.mjs";
import { DATA, Q } from "./data.mjs";
import "./polish.css";

window.fetch = async (url) => {
  const q = new URL(url, location.href).searchParams;
  const file = CODE[`${q.get("repo")}:${q.get("path")}`]?.split("\n").slice(0, -1);
  if (!file) return Response.json({ error: "not_in_flow" }, { status: 404 });
  const from = Number(q.get("from")), to = Math.min(Number(q.get("to")), file.length);
  return Response.json({ content: "analyzed", path: q.get("path"), cutLines: false, from, lines: file.slice(from - 1, to), totalLines: file.length });
};

const press = (selector) => document.querySelector(selector)?.click();
function Screen() {
  useEffect(() => {
    setTimeout(() => {
      if (Q.has("show")) [...document.querySelectorAll(".flow-header button")].find((b) => b.textContent.startsWith("다른 진입"))?.click();
      if (Q.has("step")) setTimeout(() => press(`[data-key="card:${Q.get("step")}"]`), 60);
      if (Q.has("fit")) setTimeout(() => press('.zoom-button[aria-label="전체 보기"]'), 300);
    }, 150);
  }, []);
  const { graph, run, status, view } = DATA;
  return <FlowScreenView state={{ kind: "ok", graph, run }} extras={{ run, codeStatus: status, sessionView: view, latest: null }} onRetry={() => {}} onRetryPart={() => {}} />;
}

createRoot(document.getElementById("root")).render(<Screen />);
