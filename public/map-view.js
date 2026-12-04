/* 矢量地图视口：原生 SVG viewBox 缩放、拖动、双指缩放与键盘操作。 */
(function (root) {
  'use strict';
  root.SeoulMapView = {
    create(svg, viewport, layout, notify) {
      const $ = id => document.getElementById(id);
      const b = layout.viewBox;
      const base = { x: b.x - 10, y: b.y - 10, width: b.width + 20, height: b.height + 20 };
      let view = { ...base }, zoom = 1, suppressUntil = 0, moved = false;
      const pointers = new Map();
      let lastPoint = null, lastPinch = null, startPoint = null, focusRaf = 0;
      const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      function cancelFocusAnim() { if (focusRaf) { cancelAnimationFrame(focusRaf); focusRaf = 0; } }
      function clampView(v) {
        return {
          x: Math.max(base.x - v.width * .3, Math.min(base.x + base.width - v.width * .7, v.x)),
          y: Math.max(base.y - v.height * .3, Math.min(base.y + base.height - v.height * .7, v.y)),
          width: v.width, height: v.height,
        };
      }
      function draw() {
        view = clampView(view);
        svg.setAttribute('viewBox', [view.x, view.y, view.width, view.height].join(' '));
        $('zoomLabel').textContent = Math.round(zoom * 100) + '%';
        $('btnZoomOut').disabled = zoom <= 1.001;
        $('btnZoomIn').disabled = zoom >= 3.999;
      }
      function closestOf(target, selector) {
        return target && typeof target.closest === 'function' ? target.closest(selector) : null;
      }
      function svgPoint(x, y) {
        const fallback = { x: view.x + view.width / 2, y: view.y + view.height / 2 };
        const point = svg.createSVGPoint(); point.x = x; point.y = y;
        const matrix = svg.getScreenCTM();
        if (!matrix) return fallback;
        try { return point.matrixTransform(matrix.inverse()); } catch (_) { return fallback; }
      }
      function zoomAt(factor, clientX, clientY) {
        cancelFocusAnim();
        const point = clientX == null ? { x: view.x + view.width / 2, y: view.y + view.height / 2 } : svgPoint(clientX, clientY);
        const nextZoom = Math.max(1, Math.min(4, zoom * factor));
        const ratio = zoom / nextZoom;
        view = { x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio, width: base.width / nextZoom, height: base.height / nextZoom };
        zoom = nextZoom;
        if (zoom === 1) view = { ...base };
        draw();
      }
      function pan(dx, dy) {
        cancelFocusAnim();
        const matrix = svg.getScreenCTM();
        if (!matrix || !matrix.a || !matrix.d) return;
        view.x -= dx / matrix.a; view.y -= dy / matrix.d; draw();
      }
      function pinchInfo() {
        const [a, b] = [...pointers.values()];
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
      }
      viewport.addEventListener('wheel', e => {
        if (closestOf(e.target, '.map-zoom, .map-overlay, .map-hud')) return;
        e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY);
      }, { passive: false });
      viewport.addEventListener('pointerdown', e => {
        if (closestOf(e.target, '.map-zoom, .map-overlay, .map-hud') || (e.pointerType === 'mouse' && e.button !== 0)) return;
        if (pointers.size === 0 && closestOf(e.target, '.unit-draggable')) return;
        cancelFocusAnim();
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 1) { moved = false; lastPoint = startPoint = { x: e.clientX, y: e.clientY }; }
        if (pointers.size === 2) { lastPinch = pinchInfo(); moved = true; }
      });
      viewport.addEventListener('pointermove', e => {
        if (!pointers.has(e.pointerId)) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size >= 2) {
          const now = pinchInfo();
          if (lastPinch) { zoomAt(now.distance / lastPinch.distance, now.x, now.y); pan(now.x - lastPinch.x, now.y - lastPinch.y); }
          lastPinch = now; moved = true;
        } else {
          if (!lastPoint) return;
          if (!moved && Math.hypot(e.clientX - startPoint.x, e.clientY - startPoint.y) < 6) return;
          moved = true; pan(e.clientX - lastPoint.x, e.clientY - lastPoint.y);
          lastPoint = { x: e.clientX, y: e.clientY };
        }
        try { if (!viewport.hasPointerCapture(e.pointerId)) viewport.setPointerCapture(e.pointerId); } catch (_) { }
        viewport.classList.add('dragging');
      });
      function pointerEnd(e) {
        if (!pointers.has(e.pointerId)) return;
        pointers.delete(e.pointerId);
        if (moved) suppressUntil = Date.now() + 350;
        try { if (viewport.hasPointerCapture(e.pointerId)) viewport.releasePointerCapture(e.pointerId); } catch (_) { }
        lastPinch = null;
        if (pointers.size === 1) lastPoint = startPoint = [...pointers.values()][0];
        if (!pointers.size) { lastPoint = startPoint = null; moved = false; viewport.classList.remove('dragging'); }
      }
      viewport.addEventListener('pointerup', pointerEnd);
      viewport.addEventListener('pointercancel', pointerEnd);
      viewport.addEventListener('pointerleave', e => { if (!viewport.hasPointerCapture(e.pointerId)) pointerEnd(e); });
      window.addEventListener('blur', () => {
        if (!pointers.size) return;
        pointers.clear(); lastPinch = null; lastPoint = startPoint = null; moved = false;
        viewport.classList.remove('dragging');
      });
      viewport.addEventListener('click', e => { if (Date.now() < suppressUntil && !closestOf(e.target, '.map-zoom, .map-overlay, .map-hud')) { e.preventDefault(); e.stopPropagation(); } }, true);
      const reset = () => { cancelFocusAnim(); zoom = 1; view = { ...base }; draw(); };
      $('btnZoomIn').onclick = () => zoomAt(1.25);
      $('btnZoomOut').onclick = () => zoomAt(.8);
      $('btnFit').onclick = reset;
      viewport.addEventListener('keydown', e => {
        if (e.target !== viewport || e.ctrlKey || e.metaKey || e.altKey) return;
        if (['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) e.preventDefault();
        if (e.key === '+' || e.key === '=') zoomAt(1.25);
        if (e.key === '-') zoomAt(.8);
        if (e.key === '0') reset();
        if (e.key === 'ArrowLeft') pan(65, 0);
        if (e.key === 'ArrowRight') pan(-65, 0);
        if (e.key === 'ArrowUp') pan(0, 65);
        if (e.key === 'ArrowDown') pan(0, -65);
      });
      function toggle(button, className, inverted) {
        $(button).onclick = () => {
          const enabled = $(button).getAttribute('aria-pressed') !== 'true';
          $(button).setAttribute('aria-pressed', String(enabled));
          svg.classList.toggle(className, inverted ? !enabled : enabled);
          if (button === 'btnPure') {
            const help = $('mapHelp');
            if (help) help.textContent = enabled ? '仅地图模式 · 点击「仅地图」恢复交互' : '滚轮缩放 · 拖动平移 · 点击查看格位';
            else if (enabled && notify) notify('仅地图模式 · 再点「仅地图」恢复交互');
          }
        };
      }
      toggle('btnGrid', 'show-grid'); toggle('btnUnits', 'hide-units', true); toggle('btnPure', 'pure-map');
      $('btnFullscreen').onclick = async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else if ($('boardWrap').requestFullscreen) await $('boardWrap').requestFullscreen();
          else notify('此浏览器不支持全屏，可使用浏览器缩放查看地图');
        } catch (_) { notify('全屏未能开启，请使用地图缩放按钮'); }
      };
      document.addEventListener('fullscreenchange', () => { $('btnFullscreen').textContent = document.fullscreenElement ? '退出全屏' : '全屏'; });
      draw();
      return {
        reset,
        clientToSvg: svgPoint,
        focus(id) {
          const point = layout.cells[id]; if (!point) return;
          cancelFocusAnim();
          const targetZoom = Math.max(zoom, 1.65);
          const targetView = clampView({
            x: point.x - base.width / targetZoom / 2,
            y: point.y - base.height / targetZoom / 2,
            width: base.width / targetZoom,
            height: base.height / targetZoom,
          });
          if (reduceMotion()) {
            zoom = targetZoom; view = targetView; draw(); return;
          }
          const fromView = { ...view }, fromZoom = zoom;
          const t0 = performance.now(), dur = 200;
          function step(now) {
            const p = Math.max(0, Math.min(1, (now - t0) / dur));
            const ease = 1 - Math.pow(1 - p, 3);
            zoom = fromZoom + (targetZoom - fromZoom) * ease;
            view = {
              x: fromView.x + (targetView.x - fromView.x) * ease,
              y: fromView.y + (targetView.y - fromView.y) * ease,
              width: fromView.width + (targetView.width - fromView.width) * ease,
              height: fromView.height + (targetView.height - fromView.height) * ease,
            };
            draw();
            if (p < 1) focusRaf = requestAnimationFrame(step);
            else focusRaf = 0;
          }
          focusRaf = requestAnimationFrame(step);
        },
      };
    },
  };
})(window);
