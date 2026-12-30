"""Run the deployable portal against the documented example without a gateway."""
import json
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = (ROOT / "CONTRACT.md").read_text(encoding="utf8").split("```json\n", 1)[1].split("```")[0]
BASE = "https://portal.invalid/stalker_portal/c/"


def test_portal():
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page()
        page.set_default_timeout(3000)
        errors, calls = [], []
        page.on("pageerror", lambda exc: errors.append(str(exc)))

        def respond(route):
            path = urlsplit(route.request.url).path
            if path.startswith("/api/"):
                calls.append(path)
                if path == "/api/v1/me/bootstrap":
                    return route.fulfill(status=status, json=payload)
                return route.fulfill(status=403, json={})
            name = path.removeprefix("/stalker_portal/c/") or "index.html"
            if "/" not in name and (ROOT / "portal" / name).is_file():
                return route.fulfill(path=ROOT / "portal" / name)
            route.fulfill(status=404)

        page.route("**/*", respond)
        status = 200
        for mode in ("mixed", "movies", "empty", "live"):
            payload = json.loads(EXAMPLE)
            if mode in ("movies", "empty"):
                payload["catalogue"]["channels"] = []
            if mode in ("live", "empty"):
                payload["catalogue"]["movies"] = []
            page.goto(BASE + "?profile=basic")
            page.wait_for_selector("#sidebar")
            assert page.evaluate("gateway.profile") == "me"
            for index in [1, 2, 3, 0]:
                page.locator('#sidebar [data-act="nav:%s"]' % index).click()
            assert not errors, errors
        page.keyboard.press("f")
        page.wait_for_url("**/access.html#403")
        assert calls == ["/api/v1/me/bootstrap"] * 4 + ["/api/v1/me/state"], calls
        status = 401
        page.keyboard.press("Enter")
        page.wait_for_url("**/access.html#401")
        status = 503
        page.keyboard.press("Enter")
        page.get_by_text("KPTV is unavailable").wait_for()
        assert not errors, errors
        browser.close()
        print("PASS static portal, me routes, catalogues, revocation, retry and outages")


if __name__ == "__main__":
    test_portal()
