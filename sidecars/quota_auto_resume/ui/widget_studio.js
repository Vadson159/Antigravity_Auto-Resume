    // Custom Chat Window studio: live preview, theme JSON import/export, and style/layout/element controls.

    function getEffectiveWidget(settingsObj) {
      if (widgetDraft && Date.now() < widgetDraftUntilMs) return widgetDraft;
      return Object.assign({}, WIDGET_META.defaults, settingsObj?.widget || lastOverview?.settings?.widget || {});
    }

    function renderPreviewWidget(cfg, overview) {
      const nowMs = Date.now();
      const lang = resolveWidgetLang(cfg, overview?.settings?.language);

      const canvas = document.getElementById('preview-canvas');
      canvas.dataset.backdrop = previewBackdrop;
      canvas.dataset.hasBlur = cfg.blurPx > 0 ? 'true' : 'false';
      canvas.style.setProperty('--pw-accent', cfg.accentColor || '#38bdf8');

      const below = cfg.placement === 'composer-below';
      document.getElementById('preview-composer-top').hidden = !below;
      document.getElementById('preview-composer-bottom').hidden = below;

      const host = document.getElementById('pw-host');
      const card = document.getElementById('pw-card');
      applyWidgetCssVars(host, card, cfg, '--pw-');
      card.dataset.armed = String(previewArmed);

      document.getElementById('pw-checkbox').checked = previewArmed;
      const defaultLbl = lang === 'ru' ? 'Авто-возобновление после сброса квоты' : 'Auto resume task after quota refresh';
      document.getElementById('pw-label').textContent = cfg.customLabel || defaultLbl;

      const grp = overview?.active?.matchedGroup || overview?.quotaGroups?.[0] || null;
      const grpName = grp?.shortName || 'Gemini';
      const b5 = overview?.active?.bucket5h || grp?.buckets?.find(b => b.window === '5h') || null;
      const bW = overview?.active?.bucketWeekly || grp?.buckets?.find(b => b.window === 'weekly') || null;
      const cd5 = b5?.resetAtMs ? formatCountdown(b5.resetAtMs, nowMs, lang) : (lang === 'ru' ? '4ч 08м 02с' : '4h 08m 02s');
      const cdW = bW?.resetAtMs ? formatCountdown(bW.resetAtMs, nowMs, lang) : (lang === 'ru' ? '6д 02ч 12м' : '6d 02h 12m');
      const pct5 = b5 ? b5.remainingPct : 92;
      const pctW = bW ? bW.remainingPct : 57;
      const clock = b5?.resetAtMs ? formatLocalResetClock(b5.resetAtMs, nowMs, lang) : '02:02';

      const cdEl = document.getElementById('pw-countdown');
      cdEl.hidden = !(cfg.showCountdown && previewArmed);
      document.getElementById('pw-dot').hidden = !cfg.showPulseDot;
      document.getElementById('pw-countdown-text').textContent = cd5;

      const optEl = document.getElementById('pw-options');
      optEl.hidden = !cfg.showOptionsButton;
      optEl.textContent = (lang === 'ru' ? 'Настройки' : 'Options') + ' ▾';

      const statusEl = document.getElementById('pw-status');
      statusEl.hidden = !cfg.showStatusLine;
      if (previewArmed) {
        statusEl.textContent = lang === 'ru'
          ? 'Ожидание сброса (5ч) · ' + grpName + ' · ~' + clock
          : 'Waiting for 5h reset (' + grpName + ') · ~' + clock;
      } else {
        statusEl.textContent = lang === 'ru'
          ? 'Сброс квоты (5ч) через ' + cd5 + ' (~' + clock + ') · ' + grpName
          : '5h quota resets in ' + cd5 + ' (~' + clock + ') · ' + grpName;
      }

      const c5 = document.getElementById('pw-chip-5h');
      c5.hidden = !cfg.showChip5h;
      c5.textContent = (lang === 'ru' ? '5ч: ' : '5h: ') + pct5 + '% · ' + cd5;

      const cW = document.getElementById('pw-chip-weekly');
      cW.hidden = !cfg.showChipWeekly;
      cW.textContent = (lang === 'ru' ? 'Нед: ' : 'Weekly: ') + pctW + '% · ' + cdW;

      document.getElementById('pw-meta').hidden = !(cfg.showStatusLine || cfg.showChip5h || cfg.showChipWeekly);
    }

    function renderWidgetStudio(s, overview) {
      const studio = document.getElementById('widget-studio');
      studio.classList.toggle('is-disabled', s.showInlineCheckbox === false);

      const cfg = getEffectiveWidget(s);
      const presetNames = { default: 'Default', oled: 'OLED', minimal: 'Minimal', glass: 'Glass', custom: t('wCustom') };
      document.getElementById('w-preset-badge').textContent = presetNames[cfg.preset] || t('wCustom');
      document.getElementById('btn-preview-armed').textContent = previewArmed ? t('wStateArmed') : t('wStateIdle');

      for (const btn of document.querySelectorAll('#w-preset-grid .preset-card')) {
        btn.classList.toggle('active', btn.dataset.wpreset === cfg.preset);
      }

      for (const sw of document.querySelectorAll('#w-accent-swatches .swatch-btn')) {
        sw.classList.toggle('active', sw.dataset.waccent === cfg.accentColor);
      }
      const accInput = document.getElementById('w-accentColor');
      if (document.activeElement !== accInput) accInput.value = cfg.accentColor || '#38bdf8';
      document.getElementById('w-accent-chip').style.background = cfg.accentColor || '#38bdf8';
      document.getElementById('w-accent-hex').textContent = cfg.accentColor || '#38bdf8';
      document.getElementById('w-accent-pill').classList.toggle('active', !ACCENT_SWATCHES.includes(cfg.accentColor));

      document.getElementById('w-bg-auto').classList.toggle('primary', !cfg.bgColor);
      for (const sw of document.querySelectorAll('#w-bg-swatches .swatch-btn')) {
        sw.classList.toggle('active', sw.dataset.wbg === cfg.bgColor);
      }
      const bgInput = document.getElementById('w-bgColor');
      if (document.activeElement !== bgInput) bgInput.value = cfg.bgColor || '#18181b';
      document.getElementById('w-bg-chip').style.background = cfg.bgColor || 'var(--qar-card)';
      document.getElementById('w-bg-hex').textContent = cfg.bgColor || t('wAuto');
      document.getElementById('w-bg-pill').classList.toggle('active', Boolean(cfg.bgColor) && !BG_SWATCHES.includes(cfg.bgColor));

      const units = {
        bgOpacity: '%', armedTint: '%', borderOpacity: '%', borderWidth: 'px',
        blurPx: 'px', borderRadius: 'px', fontSize: 'px', maxWidthPct: '%',
        paddingY: 'px', paddingX: 'px',
      };
      for (const rng of document.querySelectorAll('[data-wrange]')) {
        const key = rng.dataset.wrange;
        if (document.activeElement !== rng) rng.value = String(cfg[key]);
        const valEl = document.getElementById('wval-' + key);
        if (valEl) valEl.textContent = String(cfg[key]) + (units[key] || '');
      }

      for (const btn of document.querySelectorAll('#w-layout-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wlayout === cfg.layout);
      }
      for (const btn of document.querySelectorAll('#w-density-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wdensity === cfg.density);
      }
      for (const btn of document.querySelectorAll('#w-align-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.walign === cfg.align);
      }
      document.getElementById('row-w-align').classList.toggle('is-disabled', Number(cfg.maxWidthPct) >= 100);

      for (const input of document.querySelectorAll('[data-wtoggle]')) {
        const key = input.dataset.wtoggle;
        if (document.activeElement !== input) input.checked = Boolean(cfg[key]);
      }
      document.getElementById('row-w-pulse').classList.toggle('is-disabled', !cfg.showCountdown);

      for (const btn of document.querySelectorAll('#w-visibility-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wvis === cfg.visibilityMode);
      }
      for (const btn of document.querySelectorAll('#w-placement-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wplace === cfg.placement);
      }
      for (const btn of document.querySelectorAll('#w-lang-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.wlang === cfg.widgetLanguage);
      }

      const labelInput = document.getElementById('w-customLabel');
      if (document.activeElement !== labelInput) labelInput.value = cfg.customLabel || '';

      renderPreviewWidget(cfg, overview);
    }

    async function flushWidgetPatch() {
      if (widgetSaveTimer) {
        clearTimeout(widgetSaveTimer);
        widgetSaveTimer = null;
      }
      if (!pendingWidgetPatch) return;
      const patch = pendingWidgetPatch;
      pendingWidgetPatch = null;
      try {
        const updated = await postApi('/api/settings', { widget: patch });
        if (lastOverview && updated) lastOverview.settings = updated;
        if (!pendingWidgetPatch && updated?.widget) {
          widgetDraft = null;
          widgetDraftUntilMs = 0;
        }
      } catch {}
    }

    function updateWidget(patch, immediate = false) {
      const current = getEffectiveWidget(lastOverview?.settings);
      widgetDraft = mergeWidgetPatch(current, patch, WIDGET_META);
      widgetDraftUntilMs = Date.now() + 2600;
      const mergedPending = Object.assign({}, pendingWidgetPatch || {});
      if (patch.preset && WIDGET_META.presets[patch.preset]) {
        for (const k of WIDGET_PRESET_KEYS) delete mergedPending[k];
      }
      if (patch.density && WIDGET_META.densities[patch.density] && patch.paddingY === undefined && patch.paddingX === undefined && patch.fontSize === undefined) {
        delete mergedPending.paddingY;
        delete mergedPending.paddingX;
        delete mergedPending.fontSize;
      }
      pendingWidgetPatch = Object.assign(mergedPending, patch);
      renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
      if (immediate) {
        void flushWidgetPatch();
      } else {
        if (widgetSaveTimer) clearTimeout(widgetSaveTimer);
        widgetSaveTimer = setTimeout(() => { void flushWidgetPatch(); }, 120);
      }
    }

    function bindWidgetStudioEvents() {
      // Widget studio sub-tabs
      for (const btn of document.querySelectorAll('#widget-subtabs .subtab-btn')) {
        btn.addEventListener('click', () => {
          activeWidgetTab = btn.dataset.wtab;
          for (const b of document.querySelectorAll('#widget-subtabs .subtab-btn')) b.classList.toggle('active', b === btn);
          for (const pane of ['style', 'size', 'elements', 'display']) {
            document.getElementById('wpane-' + pane).hidden = activeWidgetTab !== pane;
          }
        });
      }

      // Preview toolbar controls
      document.getElementById('btn-preview-armed').addEventListener('click', () => {
        previewArmed = !previewArmed;
        renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
      });
      document.getElementById('pw-checkbox').addEventListener('change', e => {
        previewArmed = e.target.checked;
        renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
      });
      for (const btn of document.querySelectorAll('#preview-backdrop-picker .seg-opt')) {
        btn.addEventListener('click', () => {
          previewBackdrop = btn.dataset.backdrop;
          for (const b of document.querySelectorAll('#preview-backdrop-picker .seg-opt')) b.classList.toggle('active', b === btn);
          renderPreviewWidget(getEffectiveWidget(lastOverview?.settings), lastOverview);
        });
      }

      // Widget Theme Export / Import JSON
      document.getElementById('btn-theme-json').addEventListener('click', () => {
        const box = document.getElementById('theme-json-box');
        const willOpen = box.hidden;
        box.hidden = !willOpen;
        if (willOpen) {
          document.getElementById('theme-json-input').value = JSON.stringify(getEffectiveWidget(lastOverview?.settings), null, 2);
          document.getElementById('theme-json-status').hidden = true;
        }
      });
      document.getElementById('btn-theme-close').addEventListener('click', () => {
        document.getElementById('theme-json-box').hidden = true;
      });
      document.getElementById('btn-theme-copy').addEventListener('click', async () => {
        const input = document.getElementById('theme-json-input');
        const status = document.getElementById('theme-json-status');
        const jsonText = JSON.stringify(getEffectiveWidget(lastOverview?.settings), null, 2);
        input.value = jsonText;
        input.select();
        try {
          await navigator.clipboard?.writeText(jsonText);
        } catch {
          try { document.execCommand('copy'); } catch {}
        }
        status.className = 'save-feedback';
        status.textContent = t('wJsonCopied');
        status.hidden = false;
      });
      document.getElementById('btn-theme-import').addEventListener('click', async () => {
        const input = document.getElementById('theme-json-input');
        const status = document.getElementById('theme-json-status');
        try {
          const parsed = JSON.parse(input.value.trim());
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
          const allowedKeys = new Set(Object.keys(WIDGET_META.defaults || {}));
          const hasValidKey = Object.keys(parsed).some(k => allowedKeys.has(k));
          if (!hasValidKey) throw new Error('no_valid_keys');
          if (widgetSaveTimer) { clearTimeout(widgetSaveTimer); widgetSaveTimer = null; }
          pendingWidgetPatch = null;
          const updated = await postApi('/api/settings', { widget: parsed });
          if (lastOverview && updated) lastOverview.settings = updated;
          widgetDraft = null;
          widgetDraftUntilMs = 0;
          if (updated?.widget) {
            input.value = JSON.stringify(updated.widget, null, 2);
          }
          status.className = 'save-feedback';
          status.textContent = t('wJsonImported');
          status.hidden = false;
          void refresh();
        } catch {
          status.className = 'save-feedback err';
          status.textContent = t('wJsonInvalid');
          status.hidden = false;
        }
      });

      // Reset widget customization
      document.getElementById('btn-reset-widget').addEventListener('click', async () => {
        if (widgetSaveTimer) { clearTimeout(widgetSaveTimer); widgetSaveTimer = null; }
        pendingWidgetPatch = null;
        widgetDraft = Object.assign({}, WIDGET_META.defaults);
        widgetDraftUntilMs = Date.now() + 2600;
        renderWidgetStudio(lastOverview?.settings || {}, lastOverview);
        const updated = await postApi('/api/settings', { resetWidget: true });
        if (lastOverview && updated) lastOverview.settings = updated;
        void refresh();
      });

      // Preset cards
      for (const btn of document.querySelectorAll('#w-preset-grid .preset-card')) {
        btn.addEventListener('click', () => updateWidget({ preset: btn.dataset.wpreset }, true));
      }

      // Accent color swatches & picker
      for (const btn of document.querySelectorAll('#w-accent-swatches .swatch-btn')) {
        btn.addEventListener('click', () => updateWidget({ accentColor: btn.dataset.waccent }, true));
      }
      document.getElementById('w-accentColor').addEventListener('input', e => updateWidget({ accentColor: e.target.value }, false));
      document.getElementById('w-accentColor').addEventListener('change', e => updateWidget({ accentColor: e.target.value }, true));

      // Background swatches & picker
      for (const btn of document.querySelectorAll('#w-bg-swatches [data-wbg]')) {
        btn.addEventListener('click', () => updateWidget({ bgColor: btn.dataset.wbg || '' }, true));
      }
      document.getElementById('w-bgColor').addEventListener('input', e => updateWidget({ bgColor: e.target.value }, false));
      document.getElementById('w-bgColor').addEventListener('change', e => updateWidget({ bgColor: e.target.value }, true));

      // Range sliders
      for (const rng of document.querySelectorAll('[data-wrange]')) {
        const key = rng.dataset.wrange;
        rng.addEventListener('input', () => updateWidget({ [key]: Number(rng.value) }, false));
        rng.addEventListener('change', () => updateWidget({ [key]: Number(rng.value) }, true));
      }

      // Layout, density, alignment pickers
      for (const btn of document.querySelectorAll('#w-layout-picker .seg-opt')) {
        btn.addEventListener('click', () => updateWidget({ layout: btn.dataset.wlayout }, true));
      }
      for (const btn of document.querySelectorAll('#w-density-picker .seg-opt')) {
        btn.addEventListener('click', () => updateWidget({ density: btn.dataset.wdensity }, true));
      }
      for (const btn of document.querySelectorAll('#w-align-picker .seg-opt')) {
        btn.addEventListener('click', () => updateWidget({ align: btn.dataset.walign }, true));
      }

      // Element switches
      for (const input of document.querySelectorAll('[data-wtoggle]')) {
        const key = input.dataset.wtoggle;
        input.addEventListener('change', () => updateWidget({ [key]: input.checked }, true));
      }

      // Visibility, placement, widget language pickers
      for (const btn of document.querySelectorAll('#w-visibility-picker .seg-opt')) {
        btn.addEventListener('click', () => updateWidget({ visibilityMode: btn.dataset.wvis }, true));
      }
      for (const btn of document.querySelectorAll('#w-placement-picker .seg-opt')) {
        btn.addEventListener('click', () => updateWidget({ placement: btn.dataset.wplace }, true));
      }
      for (const btn of document.querySelectorAll('#w-lang-picker .seg-opt')) {
        btn.addEventListener('click', () => updateWidget({ widgetLanguage: btn.dataset.wlang }, true));
      }

      // Custom checkbox label
      const customLabelInput = document.getElementById('w-customLabel');
      customLabelInput.addEventListener('input', () => {
        renderPreviewWidget(Object.assign({}, getEffectiveWidget(lastOverview?.settings), { customLabel: customLabelInput.value.trim() }), lastOverview);
      });
      customLabelInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          updateWidget({ customLabel: customLabelInput.value.trim() }, true);
        }
      });
      document.getElementById('btn-save-wlabel').addEventListener('click', () => {
        updateWidget({ customLabel: customLabelInput.value.trim() }, true);
      });
      document.getElementById('btn-clear-wlabel').addEventListener('click', () => {
        customLabelInput.value = '';
        updateWidget({ customLabel: '' }, true);
      });
    }
