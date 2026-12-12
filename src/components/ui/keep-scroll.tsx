"use client";

import * as React from "react";

/**
 * Remembers the scroll position across soft navigations and puts it back.
 *
 * Why this exists: the admin question bank is driven by URL state — a filter,
 * a page number, a course chip, an open section. Every one of those is a link,
 * so every click is a navigation. Next's default is to scroll the new page to
 * the top, which on a long table means the reader is thrown back to the header
 * after each click. They then scroll down again, click once more, and are
 * thrown back again — which reads as "the page keeps jumping up".
 *
 * The explicit fix at the call sites is `scroll={false}` (there are none left
 * without it), but that alone is fragile: a single forgotten prop brings the
 * jump back. This component makes it structural:
 *
 *   - it records `window.scrollY` on scroll (throttled by rAF);
 *   - when only the query string changes (a filter, a page number, an opened
 *     section — all of which keep the same pathname) it re-applies that
 *     position after the route settles;
 *   - when the pathname changes it does nothing, so moving to a genuinely
 *     different page still starts at the top, as readers expect;
 *   - it never overrides a position the browser itself restores for a
 *     back/forward navigation (that is a user intent, not a jump).
 *
 * It renders nothing.
 */
export function KeepScroll() {
  const position = React.useRef(0);
  const pending = React.useRef(false);
  const lastPath = React.useRef<string>("");

  React.useEffect(() => {
    let frame = 0;

    function onScroll() {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        position.current = window.scrollY;
      });
    }

    // A popstate means the user pressed back/forward; the browser restores a
    // position and we must not fight it.
    function onPopState() {
      pending.current = false;
    }

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("popstate", onPopState);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  React.useEffect(() => {
    // Runs after every soft navigation. `location` is read at effect time, so
    // this is the settled URL, not the one being left.
    const path = window.location.pathname;
    const samePage = lastPath.current === path;
    const first = lastPath.current === "";
    lastPath.current = path;

    // A different page is a different reading context: leave the default
    // "start at the top" alone.
    if (!samePage) return;
    // Do not fight an explicit anchor navigation (`#main`, `#section`).
    if (window.location.hash) return;
    // The very first paint has nothing meaningful to restore.
    if (first) return;
    if (position.current <= 0) return;

    pending.current = true;
    const target = position.current;

    // One frame is not enough on a route with data: the document is still its
    // short loading shape, so scrollTo would clamp to the new height. Waiting
    // for the next frame after the content swap lands on the real position.
    const raf = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!pending.current) return;
        window.scrollTo({ top: target, behavior: "auto" });
        position.current = target;
        pending.current = false;
      });
    });

    return () => window.cancelAnimationFrame(raf);
  });

  return null;
}
