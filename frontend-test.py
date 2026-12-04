"""前台浏览器全量回归（V3 零遮挡指挥骰盘 + 自由行动阶段 + 4 单位自动合攻）：临时复制服务与独立存档，不修改正式房间。"""
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from urllib.error import URLError
from playwright.sync_api import sync_playwright, expect
import os
import re
import shutil
import socket
import subprocess
import time

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / "_test-output"
EXTRA_SHOT_DIR = Path(os.environ["SEOUL_SHOT_DIR"]) if os.environ.get("SEOUL_SHOT_DIR") else None


def check(condition, message):
    if not condition:
        raise AssertionError(message)
    print("PASS " + message, flush=True)


def save_shot(page, filename, full_page=False):
    page.screenshot(path=str(OUTPUT / filename), full_page=full_page)
    if EXTRA_SHOT_DIR:
        EXTRA_SHOT_DIR.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(EXTRA_SHOT_DIR / filename), full_page=full_page)


def center_of(locator):
    box = locator.bounding_box()
    if not box:
        raise AssertionError("Element has no bounding box")
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def overlap_area(a, b):
    ox = max(0.0, min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"]))
    oy = max(0.0, min(a["y"] + a["height"], b["y"] + b["height"]) - max(a["y"], b["y"]))
    return ox * oy


def assert_zero_overlap_with_board(page, selector, label):
    board_box = page.locator("#board").bounding_box()
    el_box = page.locator(selector).bounding_box()
    check(board_box is not None and el_box is not None, f"{label}: both #board and {selector} have bounding boxes")
    area = overlap_area(board_box, el_box)
    check(
        area == 0.0,
        f"{label}: {selector} has 0 overlap with #board (area={area:.1f}, board={board_box}, el={el_box})",
    )


def hex_screen_point(page, hex_id):
    return page.evaluate(
        """(hid) => {
          const svg = document.querySelector('#board');
          const c = SeoulMap.cells[hid];
          const pt = svg.createSVGPoint();
          pt.x = c.x; pt.y = c.y;
          const s = pt.matrixTransform(svg.getScreenCTM());
          return { x: s.x, y: s.y };
        }""",
        hex_id,
    )


def drag_unit_to_hex(page, unit_id, target_hex):
    ux, uy = center_of(page.locator(f'[data-unit="{unit_id}"]'))
    dst = hex_screen_point(page, target_hex)
    page.mouse.move(ux, uy)
    page.mouse.down()
    page.mouse.move(dst["x"], dst["y"], steps=12)
    page.wait_for_timeout(80)
    page.mouse.up()


def dismiss_dice_if_open(page):
    page.evaluate("""() => {
      const b = document.querySelector('#btnDiceClose');
      if (b && b.offsetParent) b.click();
    }""")


def wait_for_any_dice_result(page, roll_id, timeout=12000):
    page.wait_for_function(
        """(rid) => {
          const p = document.querySelector('#dicePanel');
          if (!p) return false;
          const curId = Number(p.dataset.rollId || '0');
          const val = Number(p.dataset.rollValue || '0');
          return p.dataset.mode === 'result' && curId >= rid && val >= 1 && val <= 6;
        }""",
        arg=roll_id,
        timeout=timeout,
    )
    return page.evaluate("""() => {
      const p = document.querySelector('#dicePanel');
      return {
        id: Number(p.dataset.rollId || '0'),
        value: Number(p.dataset.rollValue || '0'),
        text: p.innerText.trim()
      };
    }""")


def resolve_all_pendings(reb, gov, on_result=None, max_steps=35, inspire_first_combat=False):
    """按当前界面驱动双方完成所有待定投骰与待定决策。"""
    rolls_done = []
    lujben_dest_chosen = None
    inspired_done = False
    for _ in range(max_steps):
        for page in (reb, gov):
            btn_next = page.locator("#btnDiceNext")
            if btn_next.is_visible():
                btn_next.click()
                page.wait_for_timeout(120)

        acted = False
        for side_name, page in (("reb", reb), ("gov", gov)):
            roll_btn = page.locator("#btnRollDice")
            if roll_btn.is_visible() and roll_btn.is_enabled():
                if inspire_first_combat and not inspired_done:
                    chk = page.locator("#chkInspire")
                    if chk.is_visible() and chk.is_enabled():
                        if not chk.is_checked():
                            chk.check()
                        inspired_done = True
                prev_id = page.evaluate("() => Number(document.querySelector('#dicePanel')?.dataset.rollId || '0')")
                roll_btn.click()
                res = wait_for_any_dice_result(page, prev_id + 1, timeout=12000)
                rolls_done.append((side_name, res))
                if on_result:
                    on_result(side_name, page, res)
                acted = True
                page.wait_for_timeout(150)
                break
        if acted:
            continue

        for side_name, page in (("reb", reb), ("gov", gov)):
            pbox = page.locator("#pendingBox")
            opts = pbox.locator(".opts button")
            if pbox.is_visible() and opts.count() > 0:
                txt = pbox.inner_text()
                if "陆本撤离" in txt and opts.count() > 1:
                    choice_btn = opts.nth(opts.count() - 1)
                    lujben_dest_chosen = choice_btn.inner_text().strip()
                    choice_btn.click()
                else:
                    opts.first.click()
                page.wait_for_timeout(250)
                acted = True
                break
        if acted:
            continue

        still_busy = False
        for page in (reb, gov):
            mode = page.evaluate("""() => {
              const p = document.querySelector('#dicePanel');
              if (!p || p.classList.contains('hidden')) return '';
              return p.dataset.mode || '';
            }""")
            if mode in ("rolling", "prompt"):
                still_busy = True
                break
            if page.locator("#pendingBox").is_visible():
                still_busy = True
                break
        if not still_busy:
            break
        reb.wait_for_timeout(300)
    return rolls_done, lujben_dest_chosen


def main():
    OUTPUT.mkdir(exist_ok=True)
    page_errors = []
    console_errors = []
    ignore_expected_http = {"active": False}

    def attach_error_listeners(page, tag):
        page.on("pageerror", lambda err: page_errors.append(f"[{tag}] {err}"))

        def on_console(msg):
            if msg.type == "error":
                text = msg.text
                if ignore_expected_http["active"] and "Failed to load resource" in text:
                    return
                console_errors.append(f"[{tag}] {text}")

        page.on("console", on_console)

    with TemporaryDirectory(prefix="seoul-frontend-test-") as folder:
        stage = Path(folder)
        shutil.copy2(ROOT / "server.js", stage / "server.js")
        shutil.copy2(ROOT / "core.js", stage / "core.js")
        shutil.copy2(ROOT / "api-test.js", stage / "api-test.js")
        shutil.copytree(ROOT / "public", stage / "public")
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        print("Starting isolated test server: " + url, flush=True)
        server = subprocess.Popen(
            ["node", str(stage / "server.js"), str(port), "--no-open", "--no-relay"],
            cwd=str(stage),
        )
        try:
            deadline = time.monotonic() + 12
            while True:
                try:
                    with urlopen(url, timeout=1) as response:
                        check(response.status == 200, "Test server ready")
                    break
                except (URLError, TimeoutError):
                    if time.monotonic() > deadline:
                        raise RuntimeError("Test server did not start")
                    time.sleep(0.1)

            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True)
                try:
                    reb_context = browser.new_context(viewport={"width": 1440, "height": 1000}, device_scale_factor=1)
                    gov_context = browser.new_context(viewport={"width": 1440, "height": 1000}, device_scale_factor=1)
                    spectator_context = browser.new_context(viewport={"width": 1440, "height": 1000}, device_scale_factor=1)
                    reb = reb_context.new_page()
                    gov = gov_context.new_page()
                    spec = spectator_context.new_page()
                    attach_error_listeners(reb, "reb")
                    attach_error_listeners(gov, "gov")
                    attach_error_listeners(spec, "spec")

                    # 1. 矢量地图、冗余移除断言、4 步阶段条与静音开关
                    reb.goto(url, wait_until="networkidle")
                    expect(reb.locator("#mapLoading")).to_be_hidden()
                    expect(reb.locator("#lobbyOverlay")).to_be_visible()
                    check(reb.locator(".map-footer").count() == 0, "Redundant .map-footer is completely removed")
                    check(reb.locator(".map-notice").count() == 0, "Redundant .map-notice is completely removed")
                    check(reb.locator(".map-help").count() == 0, "Redundant .map-help is completely removed")
                    check(reb.locator("#rulesPanel").count() == 0, "Redundant #rulesPanel is completely removed")
                    check(reb.locator("[data-hex]").count() == 63, "All 63 vector-map hit cells are present")
                    check(reb.locator("#board image").count() == 0, "Map contains zero embedded raster images")
                    check(reb.locator("#layerTerrain path").count() > 100, "River, mountains, bridges and buildings are rendered as vectors")
                    check(reb.locator(".map-city").count() == 6, "All six original objectives have drawn building clusters")
                    check(reb.locator(".map-city-blue").count() == 1, "F2 Gyeongbokgung is rendered as the sole blue objective city")
                    blue_fill = reb.locator(".map-city-blue path").first.get_attribute("fill")
                    check(blue_fill == "#9db6cc", f"F2 blue city uses light slate-blue base fill ({blue_fill})")
                    check(reb.locator("#phaseSteps [data-phase]").count() == 4, "Phase bar shows 4 stages (bid/activate/reinforce/action)")
                    check(reb.evaluate("Boolean(window.SeoulSfx && window.SeoulDice3D)"), "SeoulSfx and SeoulDice3D modules loaded")

                    expect(reb.locator("#btnMute")).to_be_visible()
                    expect(reb.locator("#btnMute")).to_have_attribute("aria-pressed", "false")
                    reb.locator("#btnMute").click()
                    expect(reb.locator("#btnMute")).to_have_attribute("aria-pressed", "true")
                    check(reb.evaluate("localStorage.getItem('seoul-night-sfx-muted') === '1'"), "Mute button persists muted state to localStorage")
                    save_shot(reb, "desktop-lobby.png", full_page=False)

                    bad_cells = reb.evaluate("""() => Object.entries(SeoulMap.cells).filter(([id, c]) => {
                      const svg = document.querySelector('#board'); const pt = svg.createSVGPoint(); pt.x=c.x; pt.y=c.y;
                      const screen = pt.matrixTransform(svg.getScreenCTM());
                      return document.elementFromPoint(screen.x, screen.y)?.dataset.hex !== id;
                    }).map(([id]) => id)""")
                    check(not bad_cells, "Every calibrated cell center hits its own grid cell: " + str(bad_cells))

                    reb.locator("#btnGrid").click()
                    expect(reb.locator("#board")).to_have_class("show-grid")
                    reb.locator("#btnPure").click()
                    expect(reb.locator("#layerCells")).to_be_hidden()
                    reb.locator("#btnPure").click()
                    reb.locator("#btnGrid").click()
                    reb.locator("#btnZoomIn").click()
                    expect(reb.locator("#zoomLabel")).to_have_text("125%")
                    box_before = reb.locator("#board").get_attribute("viewBox")
                    reb.mouse.move(500, 400)
                    reb.mouse.down()
                    reb.mouse.move(570, 440, steps=8)
                    reb.mouse.up()
                    check(reb.locator("#board").get_attribute("viewBox") != box_before, "Map drag changes viewBox")
                    expect(reb.locator("#selectedCoord")).to_have_text("未选中")
                    reb.locator("#btnFit").click()
                    expect(reb.locator("#zoomLabel")).to_have_text("100%")
                    reb.locator('[data-objective="H3"]').click()
                    expect(reb.locator("#selectedCoord")).to_have_text("H3")
                    expect(reb.locator("#zoomLabel")).to_have_text("165%")
                    reb.locator("#mapViewport").focus()
                    reb.keyboard.press("0")
                    expect(reb.locator("#zoomLabel")).to_have_text("100%")
                    check(True, "Grid, map-only mode, zoom, drag, objective location and keyboard reset work")

                    # 2. 配对码展示与非法配对拒绝
                    reb.wait_for_function("document.querySelector('#myCode').textContent.match(/\\d+\\.\\d+\\.\\d+\\.\\d+/)")
                    check(True, "Pairing code shows this machine's IP: " + reb.locator("#myCode").inner_text())
                    ignore_expected_http["active"] = True
                    try:
                        reb.locator("#peerCode").fill("1.2.3.4-10.255.255.9")
                        reb.locator("#btnPair").click()
                        expect(reb.locator("#pairMsg")).to_have_class(re.compile("bad"), timeout=8000)
                    finally:
                        ignore_expected_http["active"] = False
                    check(True, "Pairing with unreachable peer is refused")

                    # 3. 双人入座 + 观战入座与限制
                    reb.locator("#nameInput").fill("前端测试甲")
                    reb.locator("#seatReb").click()
                    expect(reb.locator("body")).to_have_class("in-room")
                    expect(reb.locator("#sideChip")).to_have_text("反叛军")
                    expect(reb.locator("#mapHud")).to_be_visible()
                    expect(reb.locator("#commandDeck")).to_be_visible()

                    gov.goto(url, wait_until="networkidle")
                    gov.locator("#nameInput").fill("前端测试乙")
                    expect(gov.locator("#seatRebInfo")).to_contain_text("前端测试甲 在线")
                    gov.locator("#seatGov").click()
                    expect(gov.locator("#sideChip")).to_have_text("政府军")

                    spec.goto(url, wait_until="networkidle")
                    expect(spec.locator("#seatGov")).to_be_disabled()
                    expect(spec.locator("#seatReb")).to_be_disabled()
                    ignore_expected_http["active"] = True
                    try:
                        take_status = spec.evaluate(
                            "fetch('/api/join',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({side:'reb'})}).then(r=>r.status)"
                        )
                    finally:
                        ignore_expected_http["active"] = False
                    check(take_status == 400, "An online player's seat cannot be taken")
                    expect(spec.locator("#seatSpec")).to_be_enabled()
                    spec.locator("#seatSpec").click()
                    expect(spec.locator("body")).to_have_class("in-room")
                    expect(spec.locator("#sideChip")).to_have_text("观战")
                    expect(spec.locator("#chatInput")).to_be_disabled()
                    expect(spec.locator("#btnChat")).to_be_disabled()
                    expect(spec.locator("#btnReset")).to_be_hidden()
                    check(True, "Two players join, seats lock, spectator enters read-only mode")

                    # 4. 大厅 14.0 可选规则开关（同步、观战只读、重置准备）-> 双方准备 -> 开局将领自选绑定 + #pendingBox 0 遮挡
                    expect(reb.locator("#lobbyOptionsBox")).to_be_visible()
                    expect(gov.locator("#lobbyOptionsBox")).to_be_visible()
                    expect(spec.locator("#optGovLowRes")).to_be_disabled()
                    expect(spec.locator("#optPreCombatInspire")).to_be_disabled()

                    # 反叛军先准备，随后政府军勾选 14.1 + 14.2 验证重置准备与政府军资源实时变 5
                    reb.locator('#mapHud [data-hud="ready"]').click()
                    expect(reb.locator("#btnReady")).to_be_disabled()
                    gov.locator("#optGovLowRes").check()
                    expect(gov.locator("#resGov")).to_have_text("5")
                    expect(reb.locator("#optGovLowRes")).to_be_checked(timeout=6000)
                    expect(reb.locator("#resGov")).to_have_text("5")
                    expect(reb.locator("#btnReady")).to_be_enabled(timeout=6000)
                    gov.locator("#optPreCombatInspire").check()
                    expect(reb.locator("#optPreCombatInspire")).to_be_checked(timeout=6000)
                    expect(spec.locator("#optGovLowRes")).to_be_checked(timeout=6000)
                    expect(spec.locator("#optPreCombatInspire")).to_be_checked(timeout=6000)
                    save_shot(gov, "desktop-v5-lobby-options-blue-city.png", full_page=False)
                    check(True, "Lobby 14.0 optional rules sync across players/spectator, update gov res to 5, and reset ready")

                    reb.locator('#mapHud [data-hud="ready"]').click()
                    gov.locator("#btnReady").click()
                    expect(reb.locator("#optBadges")).to_be_visible()
                    expect(reb.locator('#optBadges [data-opt="govLowRes"]')).to_be_visible()
                    expect(reb.locator('#optBadges [data-opt="preCombatInspire"]')).to_be_visible()
                    expect(gov.locator("#resGov")).to_have_text("5")
                    check(True, "In-game compact badges show enabled 14.1 and 14.2 optional rules")

                    expect(reb.locator("#pendingBox")).to_be_visible()
                    expect(reb.locator("#pendingBox")).to_contain_text("开局将领绑定")
                    expect(reb.locator("#pendingBox")).to_contain_text("全斗焕")
                    expect(gov.locator("#pendingBox")).to_be_visible()
                    expect(gov.locator("#pendingBox")).to_contain_text("等待 反叛军 选择")
                    expect(spec.locator("#pendingBox")).to_be_visible()
                    assert_zero_overlap_with_board(reb, "#pendingBox", "Opening bindGeneral #pendingBox")
                    save_shot(reb, "desktop-v3-bind.png", full_page=False)

                    reb.locator("#pendingBox .opts button", has_text="首警司第30警备团").click()
                    expect(reb.locator("#pendingBox")).to_contain_text("卢泰愚")
                    reb.locator("#pendingBox .opts button", has_text="保安司直属").click()
                    expect(reb.locator("#pendingBox")).to_be_hidden()
                    expect(reb.locator("#activateBox")).to_be_visible()
                    check(reb.locator('[data-unit="r4"]').count() == 0, "Turn 1 reinforcements arrive AFTER activation (not before)")
                    check(True, "Opening general binding flow works with 0 map overlap")

                    # 4b. 同格将领自由换绑（R6 9.8）：activate 阶段查看 F2，通过按钮将全斗焕从 r2 换绑给 r1 再换回 r2
                    reb.locator('[data-hex="F2"]').click(force=True)
                    expect(reb.locator('#selContent .rebind-btn[data-rebind-gen="全斗焕"]')).to_be_visible()
                    expect(reb.locator('#selContent .rebind-btn[data-rebind-gen="卢泰愚"]')).to_be_visible()
                    reb.locator('#selContent .rebind-btn[data-rebind-gen="全斗焕"]').click()
                    expect(reb.locator('#selContent .rebind-btn[data-rebind-gen="全斗焕"]')).to_have_attribute("data-rebind-from", "r1", timeout=6000)
                    expect(reb.locator('#selContent .rebind-btn[data-rebind-gen="全斗焕"]')).to_have_attribute("data-rebind-to", "r2")
                    reb.locator('#selContent .rebind-btn[data-rebind-gen="全斗焕"]').click()
                    expect(reb.locator('#selContent .rebind-btn[data-rebind-gen="全斗焕"]')).to_have_attribute("data-rebind-from", "r2", timeout=6000)
                    # 清空可能因点击 F2 触发的激活预选，确保步骤 5 干净从 0 开始
                    if reb.locator('#mapHud [data-hud="clearSel"]').is_visible():
                        reb.locator('#mapHud [data-hud="clearSel"]').click()
                    check(True, "Same-hex general rebind buttons work and sync cleanly in activate phase")

                    # 4c. 棋子全称不截断（首警司30 / 首警司33 / 首警司MP / 陆军本部）与将领标签不遮挡棋子名
                    unit_labels = reb.evaluate("""() => {
                      const out = {};
                      for (const id of ['r2', 'r3', 'r11', 'g3', 'g1', 'r1']) {
                        const el = document.querySelector(`[data-unit="${id}"] .unit-label`);
                        out[id] = el ? el.textContent.trim() : null;
                      }
                      return out;
                    }""")
                    check(
                        unit_labels.get("r2") == "首警司30"
                        and unit_labels.get("r3") == "首警司33"
                        and unit_labels.get("r11") == "首警司MP"
                        and unit_labels.get("g3") == "陆军本部",
                        f"Unit counter labels show full names without truncation: {unit_labels}",
                    )
                    tag_overlaps = reb.evaluate("""() => {
                      const tags = [...document.querySelectorAll('.general-tag')].map(el => el.getBoundingClientRect());
                      const labels = [...document.querySelectorAll('.unit-g .unit-label')].map(el => ({
                        id: el.closest('[data-unit]')?.dataset.unit || '',
                        r: el.getBoundingClientRect(),
                      }));
                      const hits = [];
                      for (const t of tags) {
                        for (const l of labels) {
                          const ox = Math.max(0, Math.min(t.right, l.r.right) - Math.max(t.left, l.r.left));
                          const oy = Math.max(0, Math.min(t.bottom, l.r.bottom) - Math.max(t.top, l.r.top));
                          if (ox * oy > 0.5) hits.push(l.id);
                        }
                      }
                      return hits;
                    }""")
                    check(not tag_overlaps, f"General tags do not overlap any unit counter labels: {tag_overlaps}")

                    # 5. 激活 4 个单位（r1, r2, r3, r11 共 7 战力花 2 点）-> 增援阶段 3D 蓄力投骰 + 0 遮挡
                    reb.locator('[data-unit="r1"]').click()
                    expect(reb.locator('[data-unit="r1"]')).to_have_attribute("aria-pressed", "true")
                    expect(reb.locator('[data-unit="r2"]')).to_have_attribute("aria-pressed", "false")
                    expect(reb.locator("#activateInfo")).to_contain_text("已选 1")
                    reb.locator('[data-unit="r2"]').focus()
                    reb.keyboard.press("Enter")
                    expect(reb.locator("#activateInfo")).to_contain_text("已选 2")
                    reb.locator('[data-unit="r3"]').click()
                    reb.locator('[data-unit="r11"]').click()
                    expect(reb.locator("#activateInfo")).to_contain_text("已选 4")
                    check(True, "Stacked counters at F2/G2 select independently, including keyboard activation")

                    expect(reb.locator('#mapHud [data-hud="confirmActivate"]')).to_be_visible()
                    reb.locator('#mapHud [data-hud="confirmActivate"]').click()

                    # 增援阶段君子协定 3D 投骰（按住蓄力 280ms）
                    expect(reb.locator("#dicePanel")).to_be_visible()
                    expect(reb.locator("#dice3dHost .sd3d-stage")).to_be_visible()
                    expect(reb.locator("#btnRollDice")).to_be_visible()
                    expect(gov.locator("#dicePanel")).to_be_visible()
                    expect(gov.locator("#dicePanel")).to_contain_text("等待 反叛军 投掷骰子")
                    expect(spec.locator("#dicePanel")).to_be_visible()
                    expect(spec.locator("#btnRollDice")).to_be_hidden()
                    assert_zero_overlap_with_board(reb, "#dicePanel", "Reinforce 3D #dicePanel")

                    rx, ry = center_of(reb.locator("#btnRollDice"))
                    reb.mouse.move(rx, ry)
                    reb.mouse.down()
                    reb.wait_for_timeout(280)
                    charge_state = reb.evaluate("() => document.querySelector('#dice3dHost .sd3d-stage')?.dataset.state || ''")
                    check(charge_state == "charging", "Hold-to-charge triggers 3D dice charging state: " + charge_state)
                    reb.mouse.up()

                    reb_roll = wait_for_any_dice_result(reb, 1, timeout=12000)
                    gov_roll = wait_for_any_dice_result(gov, 1, timeout=12000)
                    spec_roll = wait_for_any_dice_result(spec, 1, timeout=12000)
                    check(
                        reb_roll["id"] == gov_roll["id"] == spec_roll["id"] == 1
                        and reb_roll["value"] == gov_roll["value"] == spec_roll["value"],
                        f"3D hold-to-charge dice roll synchronized to both players and spectator: id={reb_roll['id']} value={reb_roll['value']}",
                    )
                    dismiss_dice_if_open(reb)

                    # 6. 自由行动阶段（action）：
                    #    6a. 暖金色激活发光校验 + 满堆叠禁入校验
                    #    6b. 4 单位自动合攻 F1 + 单单位踢出/一键拉入
                    #    6c. 待结算宣告期间：已参战单位不可移动，未参战已激活单位 r4 可自由高亮并拖拽移动（A1->A2）+ 截图
                    #    6d. 锁定结算 3D 投骰 + 迷你 CRT + 进攻后发光熄灭校验
                    #    6e. 战后自由穿插移动 r3(G2->G3) + 陆本撤离 + endAction
                    expect(reb.locator("#actionBox")).to_be_visible()
                    expect(reb.locator('[data-unit="r4"]')).to_be_visible()

                    # 6a. 激活单位暖金色外发光校验（r1/r2/r3/r11/r4 发光，未激活敌军 g1 不发光）
                    for uid in ("r1", "r2", "r3", "r11", "r4"):
                        expect(reb.locator(f'[data-unit="{uid}"]')).to_have_attribute("data-glow", "1")
                        expect(reb.locator(f'[data-unit="{uid}"]')).to_have_class(re.compile(r"unit-activated-glow"))
                    check(reb.locator('[data-unit="g1"]').get_attribute("data-glow") is None, "Unactivated unit g1 does not glow")
                    check(True, "Activated unattacked units display warm-gold glow halo")

                    # 杜绝堆叠超限：选中 G2 的 r3，确认满堆叠的 F2 (2/2) 不可进入且拖向 F2 无法落脚
                    reb.locator('[data-unit="r3"]').click()
                    check(reb.locator(".highlight[stroke-dasharray]").count() > 0, "Action phase shows legal move polygons")
                    f2_is_legal = reb.evaluate("""() => {
                      const f2pts = SeoulMap.points('F2', 0.9);
                      return [...document.querySelectorAll('.highlight[stroke-dasharray]')].some(el => el.getAttribute('points') === f2pts);
                    }""")
                    check(not f2_is_legal, "Full-stack hex F2 (2/2) is excluded from legal move highlights for r3")
                    vx, vy = center_of(reb.locator("#mapViewport"))
                    reb.mouse.click(vx, vy, button="right")
                    check(reb.locator(".highlight[stroke-dasharray]").count() == 0, "Right-click cancels unit selection on map")
                    drag_unit_to_hex(reb, "r3", "F2")
                    expect(reb.locator('[data-unit="r3"]')).to_have_attribute("aria-label", "首警司第33警备团，G2，反叛军")
                    check(True, "Dragging r3 into full-stack hex F2 is blocked (zero over-stacking)")

                    # 6b. 4 单位先后指向 F1 自动合并为 1 场合攻（6:2 -> 3:1）
                    reb.locator('[data-unit="r1"]').click()
                    reb.locator('[data-unit="g10"]').click()
                    expect(reb.locator("#declaredList .declared-item")).to_have_count(1)
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(1)

                    drag_unit_to_hex(reb, "r2", "F1")
                    expect(reb.locator("#declaredList .declared-item")).to_have_count(1)
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(2)

                    reb.locator('[data-unit="r3"]').click()
                    reb.locator('[data-unit="g10"]').click()
                    expect(reb.locator("#declaredList .declared-item")).to_have_count(1)
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(3)

                    drag_unit_to_hex(reb, "r11", "F1")
                    expect(reb.locator("#declaredList .declared-item")).to_have_count(1)
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(4)
                    expect(reb.locator("#declaredList")).to_contain_text("4单位")
                    expect(reb.locator("#declaredList")).to_contain_text("6:2 → 3:1")
                    check(reb.locator(".attack-arrow").count() >= 2, "4-unit auto-merged attack renders converging arrows on map")
                    check(True, "4 units from F2+G2 auto-merged into 1 combined battle (6:2 -> 3:1)")

                    # 单单位踢出（removeAttackUnit）+ 一键拉入全部相邻友军 + 踢出 r3 留 r1/r2/r11 处于待结算状态
                    reb.locator('#declaredList [data-rm-unit="r3"]').click()
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(3)
                    reb.locator('#declaredList [data-rm-unit="r11"]').click()
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(2)
                    expect(reb.locator("#declaredList")).to_contain_text("2单位")
                    expect(reb.locator("#declaredList")).to_contain_text("4:2 → 2:1")
                    expect(reb.locator('#declaredList [data-join-all="F1"]')).to_be_visible()
                    reb.locator('#declaredList [data-join-all="F1"]').click()
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(4)
                    expect(reb.locator("#declaredList")).to_contain_text("4单位")
                    reb.locator('#declaredList [data-rm-unit="r3"]').click()
                    expect(reb.locator("#declaredList .unit-chip")).to_have_count(3)
                    check(True, "removeAttackUnit and one-click join-all work and recompute odds")

                    # 6c. 存在待结算宣告期间：已参战单位(r1)不可移动；未参战已激活单位(r4)可正常高亮可达格并拖拽移动！
                    reb.locator('[data-unit="r1"]').click()
                    expect(reb.locator('[data-unit="r1"]')).to_have_attribute("aria-pressed", "false")
                    check(reb.locator(".highlight[stroke-dasharray]").count() == 0, "Unit already in pending battle cannot move")

                    reb.locator('[data-unit="r4"]').click()
                    expect(reb.locator('[data-unit="r4"]')).to_have_attribute("aria-pressed", "true")
                    check(reb.locator(".highlight[stroke-dasharray]").count() > 0, "Uncommitted unit r4 shows legal move highlights while a battle is pending")
                    save_shot(reb, "desktop-v4-glow-pending-move.png", full_page=False)
                    reb.mouse.click(vx, vy, button="right")
                    drag_unit_to_hex(reb, "r4", "A2")
                    expect(reb.locator('[data-unit="r4"]')).to_have_attribute("aria-label", "第1军团第9师团，A2，反叛军")
                    expect(gov.locator('[data-unit="r4"]')).to_have_attribute("aria-label", "第1军团第9师团，A2，反叛军")
                    check(True, "Uncommitted unit r4 moves freely (A1->A2) during pending declared battle")

                    # 6d. 锁定结算 -> 14.2 战前激励勾选 + 3D 骰子（停原骰面）+ 迷你 CRT（高亮有效骰点）+ 0 重叠 + 截图
                    res_reb_before_inspire = int(reb.locator("#resReb").inner_text().strip())
                    reb.locator('#mapHud [data-hud="commitAttacks"]').click()
                    expect(reb.locator("#btnRollDice")).to_be_visible(timeout=8000)
                    expect(reb.locator("#diceInspireRow")).to_be_visible()
                    expect(reb.locator("#chkInspire")).to_be_enabled()
                    check(not reb.locator("#chkInspire").is_checked(), "Pre-combat inspire checkbox defaults to unchecked")
                    expect(reb.locator("#diceCrtHost .sd3d-crt")).to_be_visible()
                    assert_zero_overlap_with_board(reb, "#dicePanel", "Combat 3D + CRT #dicePanel (prompt)")

                    crt_verified = {"done": False}

                    def check_combat_crt(side_name, page, res):
                        if not crt_verified["done"] and side_name == "reb":
                            crt_info = page.evaluate("""() => {
                              const panel = document.querySelector('#dicePanel');
                              const stage = document.querySelector('#dice3dHost .sd3d-stage');
                              const crt = document.querySelector('#diceCrtHost .sd3d-crt');
                              const hitCells = document.querySelectorAll('#diceCrtHost .sd3d-crt-cell.is-hit').length;
                              if (!crt || !panel) return null;
                              return {
                                state: crt.dataset.state || '',
                                hitDie: Number(crt.dataset.hitDie || '0'),
                                hitResult: crt.dataset.hitResult || '',
                                hitCells: hitCells,
                                crtInspired: crt.dataset.inspired || '',
                                crtRawDie: Number(crt.dataset.rawDie || '0'),
                                panelInspired: panel.dataset.rollInspired || '',
                                panelRaw: Number(panel.dataset.rollRawValue || '0'),
                                panelVal: Number(panel.dataset.rollValue || '0'),
                                outcomeText: document.querySelector('#diceOutcome')?.textContent || '',
                                face3d: Number(stage?.dataset.face || '0'),
                                resRebNow: Number(document.querySelector('#resReb')?.textContent || '-1'),
                              };
                            }""")
                            expected_eff = max(1, crt_info["panelRaw"] - 1) if crt_info else -1
                            check(
                                crt_info is not None
                                and crt_info["state"] == "hit"
                                and crt_info["panelInspired"] == "1"
                                and 1 <= crt_info["panelRaw"] <= 6
                                and crt_info["panelVal"] == expected_eff
                                and crt_info["face3d"] == crt_info["panelRaw"]
                                and crt_info["hitDie"] == crt_info["panelVal"]
                                and crt_info["crtInspired"] == "1"
                                and crt_info["crtRawDie"] == crt_info["panelRaw"]
                                and "战前激励" in crt_info["outcomeText"]
                                and crt_info["resRebNow"] == res_reb_before_inspire - 1
                                and bool(crt_info["hitResult"])
                                and crt_info["hitCells"] == 1,
                                f"3D combat roll with 14.2 pre-combat inspire verified (3D raw face, eff CRT hit, -1 res): {crt_info}",
                            )
                            assert_zero_overlap_with_board(page, "#dicePanel", "Combat 3D + CRT #dicePanel (hit)")
                            save_shot(page, "desktop-v3-dice-crt.png", full_page=False)
                            save_shot(page, "desktop-v5-precombat-inspire-crt.png", full_page=False)
                            crt_verified["done"] = True

                    combat_rolls, _ = resolve_all_pendings(reb, gov, on_result=check_combat_crt, inspire_first_combat=True)
                    check(len(combat_rolls) >= 1 and crt_verified["done"], f"Combined battle 3D dice + inspire + CRT verified: {len(combat_rolls)} roll(s)")
                    for pg in (reb, gov):
                        dismiss_dice_if_open(pg)

                    # 6e. 结算后无缝留在 action 阶段：检验参战单位暖金发光立即熄灭、未参战激活单位保持发光 + 禁移禁二攻 + 战后穿插移动 r3
                    expect(reb.locator("#actionBox")).to_be_visible(timeout=8000)
                    expect(reb.locator('#mapHud [data-hud="endAction"]')).to_be_visible(timeout=8000)
                    # 参战后存活的单位发光熄灭
                    extinguished = []
                    for uid in ("r1", "r2", "r11"):
                        loc = reb.locator(f'[data-unit="{uid}"]')
                        if loc.count() > 0:
                            check(loc.get_attribute("data-glow") is None, f"Attacked unit {uid} glow is extinguished after combat")
                            cls = loc.get_attribute("class") or ""
                            check("unit-activated-glow" not in cls, f"Attacked unit {uid} removed .unit-activated-glow class")
                            extinguished.append(uid)
                    check(len(extinguished) >= 1, "Verified glow extinguished on surviving attacked unit(s): " + str(extinguished))
                    # 未参战的已激活单位 r3、r4 仍保持发光
                    for uid in ("r3", "r4"):
                        expect(reb.locator(f'[data-unit="{uid}"]')).to_have_attribute("data-glow", "1")
                        expect(reb.locator(f'[data-unit="{uid}"]')).to_have_class(re.compile(r"unit-activated-glow"))
                    check(True, "Unattacked activated units (r3, r4) retain warm-gold glow after others attacked")
                    # 已进攻过的单位（r1/r2/r11）不可再移也不可再攻
                    if reb.locator('[data-unit="r11"]').count() > 0:
                        reb.locator('[data-unit="r11"]').click()
                        expect(reb.locator('[data-unit="r11"]')).to_have_attribute("aria-pressed", "false")
                        reb.mouse.click(vx, vy, button="right")
                    if reb.locator('[data-unit="r1"]').count() > 0:
                        reb.locator('[data-unit="r1"]').click()
                        expect(reb.locator('[data-unit="r1"]')).to_have_attribute("aria-pressed", "false")
                        check(reb.locator(".highlight[stroke-dasharray]").count() == 0, "Attacked unit r1 cannot move again in the same turn")
                        check(reb.locator(".highlight-atk").count() == 0, "Attacked unit r1 cannot attack twice in the same turn")
                    # 若总理公馆直属 g10 仍在 F1，验证未参战的 r3 仍可对同一格 F1 发起新一波进攻（规则 9.1）
                    g10_at_f1 = reb.evaluate("() => Boolean(document.querySelector('[data-unit=\"g10\"]')?.getAttribute('aria-label')?.includes('F1'))")
                    if g10_at_f1:
                        reb.locator('[data-unit="r3"]').click()
                        check(reb.locator(".highlight-atk").count() >= 1, "Rule 9.1: Unattacked unit r3 can launch a second wave against same hex F1")
                        reb.mouse.click(vx, vy, button="right")

                    # 自由穿插移动 B：拖拽 r3 从 G2 到 G3（触发陆本撤离投骰与政府军自选目标格）
                    drag_unit_to_hex(reb, "r3", "G3")
                    expect(reb.locator('[data-unit="r3"]')).to_have_attribute("aria-label", "首警司第33警备团，G3，反叛军")
                    expect(gov.locator('[data-unit="r3"]')).to_have_attribute("aria-label", "首警司第33警备团，G3，反叛军")
                    check(True, "Action phase step 3: Free interleave move B (r3 G2->G3) after combat works")

                    expect(gov.locator("#btnRollDice")).to_be_visible(timeout=8000)
                    lujben_rolls, lujben_dest = resolve_all_pendings(reb, gov)
                    check(any(s == "gov" for s, _ in lujben_rolls), f"Lujben evacuation interactive roll executed by gov: {len(lujben_rolls)} roll(s)")
                    check(lujben_dest is None, "Lujben evacuation auto-retreats to H3 without lujbenDest modal when H3 is free")
                    gov_lj_roll = next(r for s, r in lujben_rolls if s == "gov")
                    if gov_lj_roll["value"] < 5:
                        expect(gov.locator('[data-unit="g3"]')).to_have_attribute("aria-label", "陆军本部直属，H3，政府军")
                        check(True, f"Lujben rolled {gov_lj_roll['value']} (<5) and auto-retreated to H3")
                    else:
                        expect(gov.locator('[data-unit="g3"]')).to_have_attribute("aria-label", "陆军本部直属，G5，政府军")
                        check(True, f"Lujben rolled {gov_lj_roll['value']} (>=5) and stayed at G5")
                    for pg in (reb, gov):
                        dismiss_dice_if_open(pg)

                    # 7. 战报坐标点击定位地图 + 辅信息 Tab 切换
                    reb.locator("#btnFit").click()
                    expect(reb.locator("#zoomLabel")).to_have_text("100%")
                    first_hex_btn = reb.locator("#log .log-hex[data-jump-hex]").first
                    expect(first_hex_btn).to_be_visible()
                    jump_hex = first_hex_btn.get_attribute("data-jump-hex")
                    first_hex_btn.click()
                    expect(reb.locator("#selectedCoord")).to_have_text(jump_hex)
                    reb.wait_for_function("parseInt(document.querySelector('#zoomLabel').textContent) > 100")
                    check(True, "Clicking hex coordinate in battle log focuses and highlights hex: " + jump_hex)
                    reb.locator("#btnFit").click()

                    reb.locator('.aux-tab[data-tab="reinf"]').click()
                    expect(reb.locator("#reinfPanel")).to_be_visible()
                    reb.locator('.aux-tab[data-tab="log"]').click()
                    expect(reb.locator("#logPanel")).to_be_visible()
                    check(True, "Auxiliary tabs (log / obj / reinf) switch cleanly")

                    # 结束反叛军行动 -> 政府军第 1 回合
                    reb.locator('#mapHud [data-hud="endAction"]').click()
                    expect(gov.locator("#activateBox")).to_be_visible(timeout=8000)
                    gov.locator('[data-unit="g1"]').click()
                    expect(gov.locator('[data-unit="g1"]')).to_have_attribute("aria-pressed", "true")
                    gov.locator("#btnUnits").click()
                    expect(gov.locator('[data-unit="g1"]')).to_be_hidden()
                    gov.locator("#btnUnits").click()
                    expect(gov.locator('[data-unit="g1"]')).to_be_visible()

                    # 聊天 XSS 转义与同步 + 战报始终自动吸底验证
                    reb.locator("#chatInput").fill("<b>原图联机测试</b>")
                    reb.locator("#btnChat").click()
                    expect(gov.locator("#log")).to_contain_text("<b>原图联机测试</b>")
                    expect(spec.locator("#log")).to_contain_text("<b>原图联机测试</b>")
                    check(gov.locator("#log b:text('原图联机测试')").count() == 0, "Chat text is escaped, not rendered as HTML")
                    for idx in range(6):
                        reb.locator("#chatInput").fill(f"吸底校验消息-{idx + 1}")
                        reb.locator("#btnChat").click()
                    expect(reb.locator("#log")).to_contain_text("吸底校验消息-6", timeout=6000)
                    reb.wait_for_timeout(120)
                    log_scroll = reb.evaluate("""() => {
                      const el = document.querySelector('#log');
                      return { top: el.scrollTop, h: el.clientHeight, sh: el.scrollHeight, gap: el.scrollHeight - el.clientHeight - el.scrollTop };
                    }""")
                    check(log_scroll["sh"] > log_scroll["h"] and log_scroll["gap"] <= 4, f"Battle log auto-scrolls to bottom on new entries: {log_scroll}")
                    reb.locator('.aux-tab[data-tab="obj"]').click()
                    reb.locator('.aux-tab[data-tab="log"]').click()
                    reb.wait_for_timeout(120)
                    log_scroll_after_tab = reb.evaluate("""() => {
                      const el = document.querySelector('#log');
                      return el.scrollHeight - el.clientHeight - el.scrollTop;
                    }""")
                    check(log_scroll_after_tab <= 4, f"Battle log stays scrolled to bottom after tab switch (gap={log_scroll_after_tab})")

                    # 8. 推进政府军第 1 回合 -> 第 2 回合竞价亮牌 + #bidRevealCard 0 遮挡硬断言
                    gov.locator('#mapHud [data-hud="skipActivate"]').click()
                    expect(gov.locator("#btnRollDice")).to_be_visible(timeout=8000)
                    resolve_all_pendings(reb, gov)
                    for pg in (reb, gov):
                        dismiss_dice_if_open(pg)
                    expect(gov.locator('#mapHud [data-hud="endAction"]')).to_be_visible(timeout=8000)
                    gov.locator('#mapHud [data-hud="endAction"]').click()

                    expect(reb.locator("#bidBox")).to_be_visible(timeout=8000)
                    expect(gov.locator("#bidBox")).to_be_visible(timeout=8000)
                    reb.locator('#mapHud [data-hud="bid"][data-n="3"]').click()
                    gov.locator('#bidBtns [data-n="1"]').click()
                    expect(reb.locator("#bidRevealCard")).to_be_visible(timeout=8000)
                    expect(gov.locator("#bidRevealCard")).to_be_visible(timeout=8000)
                    expect(spec.locator("#bidRevealCard")).to_be_visible(timeout=8000)
                    assert_zero_overlap_with_board(reb, "#bidRevealCard", "Turn 2 #bidRevealCard")
                    save_shot(reb, "desktop-v3-bid-reveal.png", full_page=False)
                    check(True, "Turn 2 secret bid reveal card synchronized with 0 map overlap")

                    # 刷新重连保态 + 静音持久化
                    reb.reload(wait_until="domcontentloaded")
                    expect(reb.locator("body")).to_have_class("in-room")
                    expect(reb.locator('[data-unit="r3"]')).to_have_attribute("aria-label", "首警司第33警备团，G3，反叛军")
                    expect(reb.locator("#btnMute")).to_have_attribute("aria-pressed", "true")
                    check(True, "Reload preserves game state and persisted mute setting")

                    # 8b. 推进至第 3 回合政府军行动阶段：验证金浦野炮方案 A（点击 g9 直接橙红高亮 3 格内除 F1 敌格 + 蓝格移动 + 一键开火）
                    #     以及第 4 回合未激活 g9 点击仍不灰化且直接橙红高亮
                    # 快速结束第 2 回合（反叛军先手 -> 政府军后手）
                    for side_pg in (reb, gov):
                        expect(side_pg.locator("#activateBox")).to_be_visible(timeout=8000)
                        side_pg.locator('#mapHud [data-hud="skipActivate"]').click()
                        resolve_all_pendings(reb, gov)
                        for pg in (reb, gov):
                            dismiss_dice_if_open(pg)
                        expect(side_pg.locator('#mapHud [data-hud="endAction"]')).to_be_visible(timeout=8000)
                        side_pg.locator('#mapHud [data-hud="endAction"]').click()

                    # 第 3 回合竞价：政府军出 4、反叛军出 1（政府军先手）
                    expect(gov.locator("#bidBox")).to_be_visible(timeout=8000)
                    expect(gov.locator("#resGov")).to_have_text("5")
                    gov.locator('#bidBtns [data-n="4"]').click()
                    reb.locator('#bidBtns [data-n="1"]').click()
                    expect(gov.locator("#activateBox")).to_be_visible(timeout=8000)
                    gov.locator('#mapHud [data-hud="skipActivate"]').click()
                    resolve_all_pendings(reb, gov)
                    for pg in (reb, gov):
                        dismiss_dice_if_open(pg)
                    expect(gov.locator("#actionBox")).to_be_visible(timeout=8000)
                    expect(gov.locator('[data-unit="g9"]')).to_be_visible()

                    # 点击第 3 回合新登场（已激活）的 g9：同时橙红高亮 3 格内（除 F1）反叛军格 + 蓝格移动
                    gov.locator('[data-unit="g9"]').click()
                    bomb_targets = gov.evaluate("""() => [...document.querySelectorAll('.highlight-bombard[data-bombard-target]')].map(el => el.dataset.bombardTarget)""")
                    check(len(bomb_targets) >= 1 and "F1" not in bomb_targets, f"T3 clicking g9 highlights bombard targets within 3 hexes (excluding F1): {bomb_targets}")
                    check(gov.locator(".highlight[stroke-dasharray]").count() > 0, "Activated g9 simultaneously shows blue legal move hexes")
                    expect(gov.locator("#hudText")).to_contain_text("点橙红格炮击")
                    expect(gov.locator("#hudText")).to_contain_text("点蓝格移动")
                    expect(gov.locator("#actionHint")).to_contain_text("点橙红格炮击")
                    save_shot(gov, "desktop-v5-artillery-direct-highlight.png", full_page=False)

                    # 直接点击一个橙红高亮目标格一键开火
                    target_hex = bomb_targets[0]
                    pt_bomb = hex_screen_point(gov, target_hex)
                    gov.mouse.click(pt_bomb["x"], pt_bomb["y"])
                    expect(gov.locator("#dicePanel")).to_be_visible(timeout=8000)
                    expect(gov.locator("#diceKind")).to_have_text("金浦野炮")
                    expect(gov.locator("#btnRollDice")).to_be_visible(timeout=8000)
                    bomb_rolls, _ = resolve_all_pendings(reb, gov)
                    check(any(s == "gov" for s, _ in bomb_rolls), f"Direct click on highlighted target {target_hex} triggered artillery roll")
                    for pg in (reb, gov):
                        dismiss_dice_if_open(pg)

                    # 推进到第 4 回合政府军（跳过激活使 g9 未激活），验证未激活 g9 不灰化且点击仍橙红高亮
                    expect(gov.locator('#mapHud [data-hud="endAction"]')).to_be_visible(timeout=8000)
                    gov.locator('#mapHud [data-hud="endAction"]').click()
                    expect(reb.locator("#activateBox")).to_be_visible(timeout=8000)
                    reb.locator('#mapHud [data-hud="skipActivate"]').click()
                    resolve_all_pendings(reb, gov)
                    expect(reb.locator('#mapHud [data-hud="endAction"]')).to_be_visible(timeout=8000)
                    reb.locator('#mapHud [data-hud="endAction"]').click()
                    expect(gov.locator("#bidBox")).to_be_visible(timeout=8000)
                    gov.locator('#bidBtns [data-n="4"]').click()
                    reb.locator('#bidBtns [data-n="1"]').click()
                    expect(gov.locator("#activateBox")).to_be_visible(timeout=8000)
                    gov.locator('#mapHud [data-hud="skipActivate"]').click()
                    expect(gov.locator("#actionBox")).to_be_visible(timeout=8000)
                    g9_cls = gov.locator('[data-unit="g9"]').get_attribute("class") or ""
                    check("unit-off" not in g9_cls, "Unactivated g9 with targets in range is NOT dimmed in T4 action start")
                    gov.locator('[data-unit="g9"]').click()
                    bomb_targets_t4 = gov.evaluate("""() => [...document.querySelectorAll('.highlight-bombard[data-bombard-target]')].map(el => el.dataset.bombardTarget)""")
                    check(len(bomb_targets_t4) >= 1 and "F1" not in bomb_targets_t4, f"Unactivated g9 directly highlights bombard targets in T4: {bomb_targets_t4}")
                    check(gov.locator(".highlight[stroke-dasharray]").count() == 0, "Unactivated g9 has no move highlights while showing bombard highlights")

                    # 9. 手机端（大厅 + 观战入局）与多分辨率零横向溢出、双指缩放
                    mobile_context = browser.new_context(
                        viewport={"width": 390, "height": 844},
                        is_mobile=True,
                        has_touch=True,
                        device_scale_factor=1,
                    )
                    mobile = mobile_context.new_page()
                    attach_error_listeners(mobile, "mobile")
                    mobile.goto(url, wait_until="networkidle")
                    expect(mobile.locator("#mapLoading")).to_be_hidden()
                    check(mobile.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Mobile 390px lobby has no horizontal page overflow")
                    save_shot(mobile, "mobile-lobby.png", full_page=False)

                    mobile.locator("#seatSpec").click()
                    expect(mobile.locator("body")).to_have_class("in-room")
                    expect(mobile.locator("#commandDeck")).to_be_visible()
                    expect(mobile.locator("#mapHud")).to_be_visible()
                    mobile.evaluate("scrollTo(0, 0)")
                    mobile.wait_for_timeout(120)
                    check(mobile.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Mobile 390px in-room game view with HUD has no horizontal overflow")
                    save_shot(mobile, "mobile-v3-game.png", full_page=False)

                    for width, height in [(360, 800), (760, 900), (900, 768), (1440, 900)]:
                        mobile.set_viewport_size({"width": width, "height": height})
                        check(mobile.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"Layout fits {width}px screen")

                    mobile.set_viewport_size({"width": 390, "height": 844})
                    mobile.evaluate("scrollTo(0, 0)")
                    touch = mobile_context.new_cdp_session(mobile)
                    touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 145, "y": 330, "id": 1}, {"x": 245, "y": 330, "id": 2}]})
                    for offset in (10, 20, 30, 40):
                        touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": 145 - offset, "y": 330, "id": 1}, {"x": 245 + offset, "y": 330, "id": 2}]})
                    touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
                    mobile.wait_for_function("parseInt(document.querySelector('#zoomLabel').textContent) > 100")
                    check(True, "Two-finger touch pinch zooms the vector map")
                    mobile.locator("#btnFit").click()
                    mobile.close()

                    # 9b. 中途认输终局卡片校验（不误显示“第 6 回合结束卢载铉存活直接胜”，且观战文案不引导点隐藏按钮）
                    gov.locator('#mapHud [data-hud="endAction"]').click()
                    expect(reb.locator("#activateBox")).to_be_visible(timeout=8000)
                    reb.locator('#mapHud [data-hud="skipActivate"]').click()
                    resolve_all_pendings(reb, gov)
                    expect(reb.locator("#btnResign")).to_be_visible(timeout=8000)
                    reb.once("dialog", lambda d: d.accept())
                    reb.locator("#btnResign").click()
                    expect(reb.locator("#overBox")).to_be_visible(timeout=8000)
                    expect(spec.locator("#overBox")).to_be_visible(timeout=8000)
                    reb_over_txt = reb.locator("#overBox").inner_text()
                    spec_over_txt = spec.locator("#overBox").inner_text()
                    check(
                        "政府军胜利" in reb_over_txt
                        and "认输" in reb_over_txt
                        and "第 6 回合结束，卢载铉仍在图上" not in reb_over_txt,
                        f"Mid-game resign overBox shows resign reason instead of T6 Lu-alive message: {reb_over_txt!r}",
                    )
                    check(
                        "点击顶部「新开一局」" not in spec_over_txt,
                        f"Spectator overBox does not prompt hidden reset button: {spec_over_txt!r}",
                    )

                    # 10. 失效身份回大厅
                    stale_context = browser.new_context()
                    stale_context.add_init_script("localStorage.setItem('seoul-night-1979-identity', JSON.stringify({token:'invalid', side:'gov'}))")
                    stale = stale_context.new_page()
                    attach_error_listeners(stale, "stale")
                    stale.goto(url, wait_until="domcontentloaded")
                    expect(stale.locator("#lobbyOverlay")).to_be_visible()
                    expect(stale.locator("#seatGov")).to_be_visible()
                    check(True, "Invalid stored identity returns to side selection instead of retrying forever")
                    stale_context.close()

                    # 11. 隔离存档端到端校验：将领逃脱成功战报日志 + 终局反叛军 5 分项得分明细卡片 + 战报吸底
                    score_dir = stage / "score-data"
                    score_dir.mkdir(parents=True, exist_ok=True)
                    subprocess.run(
                        [
                            "node",
                            "-e",
                            (
                                "const fs=require('fs'), path=require('path');"
                                "const E=require('./public/engine.js');"
                                "const g=new E.Game();"
                                "g.phase='action'; g.turn=6; g.activeSide='reb';"
                                "for(const u of g.units){u.loc=null;u.dead=false;u.generals=[];}"
                                "const g3=g.unit('g3'); g3.loc='G5'; g3.generals=[{name:'尹诚敏',mod:1}];"
                                "const g6=g.unit('g6'); g6.loc='H5';"
                                "const r1=g.unit('r1'); r1.loc='F1'; r1.generals=[{name:'全斗焕',mod:2}];"
                                "const r2=g.unit('r2'); r2.loc='F2';"
                                "const r3=g.unit('r3'); r3.loc='G5';"
                                "g._rng=()=>3;"
                                "g.killUnit(g3,'战斗损失');"
                                "g.action('gov',{type:'roll',id:g.pending[0].id});"
                                "g.action('gov',{type:'resolve',id:g.pending[0].id,choice:'g6'});"
                                "g.occupant={F1:'reb',F2:'reb',H3:'gov',G5:'reb',F6:'gov',I6:'gov'};"
                                "g.vp={govUnitsKilled:[{id:'g6',name:'第6军团第26师团',size:'XX'},{id:'g3',name:'陆军本部直属',size:'I'}],"
                                "govGeneralsKilled:['卢载铉','张泰玩'],"
                                "rebUnitsKilled:[{id:'r11',name:'首警司宪兵团',size:'III'}],"
                                "rebGeneralsKilled:['卢泰愚']};"
                                "g.endGame();"
                                "const ser=JSON.parse(JSON.stringify(g,(k,v)=>k.startsWith('_')?undefined:v));"
                                "fs.writeFileSync(path.join(process.argv[1],'rooms.json'),JSON.stringify({rooms:{MAIN:{game:ser,players:{},spectators:[],version:5}}}),'utf8');"
                            ),
                            str(score_dir),
                        ],
                        cwd=str(stage),
                        check=True,
                        timeout=15,
                    )
                    with socket.socket() as probe2:
                        probe2.bind(("127.0.0.1", 0))
                        score_port = probe2.getsockname()[1]
                    score_url = f"http://127.0.0.1:{score_port}"
                    score_srv = subprocess.Popen(
                        ["node", str(stage / "server.js"), str(score_port), "--no-open", "--no-relay", f"--data-dir={score_dir}"],
                        cwd=str(stage),
                    )
                    try:
                        dl2 = time.monotonic() + 10
                        while True:
                            try:
                                with urlopen(score_url + "/api/status", timeout=1) as resp2:
                                    if resp2.status == 200:
                                        break
                            except (URLError, TimeoutError):
                                if time.monotonic() > dl2:
                                    raise RuntimeError("Score verification server did not start")
                                time.sleep(0.1)
                        score_ctx = browser.new_context(viewport={"width": 1440, "height": 1000}, device_scale_factor=1)
                        score_pg = score_ctx.new_page()
                        attach_error_listeners(score_pg, "score")
                        score_pg.goto(score_url, wait_until="networkidle")
                        score_pg.locator("#seatReb").click()
                        expect(score_pg.locator("#overBox")).to_be_visible(timeout=8000)
                        expect(score_pg.locator("#scoreBreakdown")).to_be_visible(timeout=8000)
                        sb_text = score_pg.locator("#scoreBreakdown").inner_text()
                        for kw in ("反叛军得分明细", "占领目标城市", "歼灭政府军单位", "歼灭政府军将领", "反叛军阵亡单位", "反叛军阵亡将领", "= 12 分"):
                            check(kw in sb_text, f"Endgame score breakdown card renders '{kw}'")
                        log_txt_score = score_pg.locator("#log").inner_text()
                        check(
                            "尹诚敏 逃脱判定掷出 3（≤4），逃脱成功" in log_txt_score
                            and "尹诚敏（逃脱判定掷出 3） 转移绑定到" in log_txt_score,
                            "Battle log displays general escape success roll and transfer record",
                        )
                        score_pg.wait_for_timeout(120)
                        score_gap = score_pg.evaluate("() => { const el=document.querySelector('#log'); return el.scrollHeight - el.clientHeight - el.scrollTop; }")
                        check(score_gap <= 4, f"Endgame battle log stays scrolled to bottom (gap={score_gap})")
                        save_shot(score_pg, "desktop-v6-score-breakdown.png", full_page=False)
                        score_ctx.close()
                    finally:
                        score_srv.terminate()
                        try:
                            score_srv.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            score_srv.kill()
                            score_srv.wait()

                    check(not page_errors, "No browser pageerror: " + str(page_errors))
                    check(not console_errors, "No browser console error: " + str(console_errors))
                finally:
                    browser.close()

            print("Running full six-round API regression...", flush=True)
            subprocess.run(["node", str(stage / "api-test.js"), str(port)], cwd=str(stage), check=True, timeout=60)
            print("ALL FRONTEND AND API TESTS PASSED", flush=True)
            print("Screenshots: " + str(OUTPUT), flush=True)
        finally:
            server.terminate()
            try:
                server.wait(timeout=8)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


if __name__ == "__main__":
    main()
