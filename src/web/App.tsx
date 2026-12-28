import { useEffect, useState } from "react";
import { AppHeader } from "./AppHeader";
import { ErrorBoundary } from "./ErrorBoundary";
import { FlowScreen } from "./flow/FlowScreen";
import { focusOnArrival } from "./focusLoss";
import { ProgressScreen } from "./progress/ProgressScreen";
import { documentTitleOf, parseRoute, routeKey, type Route } from "./route";
import { SessionListScreen } from "./sessions/SessionListScreen";
import { SettingsScreen } from "./settings/SettingsScreen";

/** R129, R173: the hash picks the screen. */
export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  // R173: the progress screen names the document after its session and the flow screen after its flow, once they know them.
  // Keyed like the screen, so the route is read for its key only: another hash for the same screen (a run id in capitals)
  // keeps the title that screen has set.
  const key = routeKey(route);
  useEffect(() => {
    document.title = documentTitleOf(route);
  }, [key]);

  // R174: the common header stays when a screen cannot be drawn. R173: another address, also another run or flow, draws
  // anew, also after a screen that could not be drawn.
  const withHeader = route.page === "sessions" || route.page === "analysis" || route.page === "settings";
  return (
    <>
      {withHeader && <AppHeader route={route} />}
      <ErrorBoundary key={key} home={route.page === "sessions"}>
        {route.page === "sessions" && <SessionListScreen />}
        {route.page === "settings" && <SettingsScreen />}
        {route.page === "analysis" && <ProgressScreen runId={route.runId} />}
        {route.page === "flow" && <FlowScreen flowId={route.flowId} />}
        {route.page === "unknown" && <UnknownPage />}
      </ErrorBoundary>
    </>
  );
}

export function UnknownPage() {
  return (
    <main className="page">
      <h1 tabIndex={-1} ref={focusOnArrival}>주소에 맞는 화면이 없습니다.</h1>
      <p><a href="#/">세션 목록</a></p>
    </main>
  );
}
