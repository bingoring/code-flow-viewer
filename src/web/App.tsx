import { useEffect, useState } from "react";
import { AppHeader } from "./AppHeader";
import { ErrorBoundary } from "./ErrorBoundary";
import { FlowScreen } from "./flow/FlowScreen";
import { HomePage } from "./HomePage";
import { documentTitleOf, parseRoute, routeKey, type Route } from "./route";
import { SessionListScreen } from "./sessions/SessionListScreen";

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
        {/* Until its screen comes (2-6 task 11), the settings show the 2-1 page. */}
        {route.page === "settings" && <HomePage />}
        {route.page === "analysis" && <AnalysisPlaceholder />}
        {route.page === "flow" && <FlowScreen flowId={route.flowId} />}
        {route.page === "unknown" && <UnknownPage />}
      </ErrorBoundary>
    </>
  );
}

/** The place of the progress screen until it comes (2-6 task 10). */
function AnalysisPlaceholder() {
  return (
    <main className="screen screen-mid">
      <a className="crumb" href="#/">세션 목록</a>
      <h1 tabIndex={-1}>분석</h1>
    </main>
  );
}

export function UnknownPage() {
  return (
    <main className="page">
      <p role="alert">주소에 맞는 화면이 없습니다.</p>
      <p><a href="#/">세션 목록</a></p>
    </main>
  );
}
