    // Core sidebar state, i18n, API transport, sparklines, and 1s local countdown ticker.
    const BACKEND_SYNC_MS = 4000;
    const LOCAL_TICK_MS = 1000;

    let lastOverview = null;
    let activeTab = 'main';
    let activeSettingsTab = 'general';
    let activeWidgetTab = 'style';
    let showQuotaCharts = false;
    let scheduleRowOpen = false;
    let previewArmed = true;
    let previewBackdrop = 'theme';
    let widgetDraft = null;
    let widgetDraftUntilMs = 0;
    let pendingWidgetPatch = null;
    let widgetSaveTimer = null;
    let saveToastTimer = null;
    let webhookToastTimer = null;
    let clearQueueConfirmTimer = null;
    let clearQueueArmed = false;
    let editingTaskId = null;
    let editLoopMode = 'once';
    let editScheduleDirty = false;
    let editClearSchedule = false;
    let lastRenderedPresetsSig = '';
    let webhookDirty = false;
    let promptDirty = false;
    let refreshInFlight = false;
    let refreshQueued = false;
    let convRefreshInFlight = false;
    let convRefreshQueued = false;
    let lastConversationsData = null;
    let lastRenderedRecentSig = '';
    let convFilter = 'all';
    const selectedConvIds = new Set();
    const armingConvIds = new Set();
    let convFeedbackTimer = null;
    let convSyncCounter = 0;

    function resolveLang(pref) {
      if (pref === 'ru' || pref === 'en') return pref;
      return (navigator.language || '').toLowerCase().startsWith('ru') ? 'ru' : 'en';
    }

    function currentLang() {
      return resolveLang(lastOverview?.settings?.language);
    }

    function t(key) {
      const lang = currentLang();
      const table = DICT[lang] || DICT.en;
      if (Object.prototype.hasOwnProperty.call(table, key)) return table[key];
      if (Object.prototype.hasOwnProperty.call(DICT.en, key)) return DICT.en[key];
      return key;
    }

    function applyI18n() {
      for (const el of document.querySelectorAll('[data-i18n]')) {
        const val = t(el.dataset.i18n);
        if (val && el.textContent !== val) el.textContent = val;
      }
      const presetInput = document.getElementById('custom-preset-label');
      if (presetInput) presetInput.placeholder = t('customPresetPlaceholder');
    }

    function localizeReason(reason) {
      const map = {
        quota_refreshed: 'rQuotaRefreshed',
        quota_refreshed_early: 'rQuotaRefreshedEarly',
        timer_elapsed_unverified: 'rTimerElapsed',
        timer_elapsed_override: 'rTimerOverride',
        scheduled_time: 'rScheduledTime',
        loop_completed: 'rLoopCompleted',
        queue_cleared: 'rQueueCleared',
        manual_trigger: 'rManual',
        user_already_continued: 'rUserContinued',
        generation_already_resumed: 'rGenResumed',
        conversation_already_running: 'rAlreadyRunning',
        weekly_limit_skipped: 'rWeeklySkipped',
        user_unchecked: 'rUserUnchecked',
      };
      if (reason && map[reason]) return t(map[reason]);
      return reason || '';
    }

    function localizeStatus(status) {
      if (status === 'resumed') return t('stResumed');
      if (status === 'completed') return t('stCompleted');
      if (status === 'canceled') return t('stCanceled');
      if (status === 'failed') return t('stFailed');
      return status || '';
    }

    function localizeWindow(win) {
      if (win === 'scheduled') return t('winScheduled');
      if (win === 'weekly') return t('weekly');
      if (win === 'both') return t('win5hShort') + ' + ' + t('weekly');
      if (win === 'rate_limit') return t('winRate');
      if (win === '5h') return t('fiveHours');
      return win && win !== 'none' && win !== 'unknown' ? win : t('fiveHours');
    }

    function localizeTaskNote(task, nowMs = Date.now(), lang = currentLang()) {
      if (!task) return '';
      if (task.waitReason === 'git_changed' && task.gitWarning) {
        if (task.gitWarning.reason === 'branch_changed') {
          return t('noteGitBranch') + ' (' + (task.gitWarning.oldBranch || '?') + ' → ' + (task.gitWarning.newBranch || '?') + ')';
        }
        return t('noteGitCommits') + ' (' + String(task.gitWarning.oldCommit || '').slice(0, 7) + ' → ' + String(task.gitWarning.newCommit || '').slice(0, 7) + ')';
      }
      if (task.waitReason === 'wake_grace') return t('noteWakeGrace');
      if (task.waitReason === 'user_paused') return t('noteUserPaused');
      if (task.waitReason === 'scheduled') {
        const clk = task.scheduledAtMs ? formatLocalResetClock(task.scheduledAtMs, nowMs, lang) : '';
        return t('noteScheduled') + (clk ? ' ' + clk : '');
      }
      if (task.waitReason === 'snoozed') {
        const clk = task.snoozedUntilMs ? formatLocalResetClock(task.snoozedUntilMs, nowMs, lang) : '';
        return t('noteSnoozed') + (clk ? ' ' + clk : '');
      }
      if (task.waitReason === 'quiet_hours') {
        const m = /(\d{2}:\d{2})/.exec(task.statusNote || '');
        return t('noteQuietHours') + (m ? ' ' + m[1] : '');
      }
      if (task.waitReason === 'queue_busy') return t('noteQueueBusy');
      if (task.waitReason === 'queue_stagger') {
        const m = /\((\d+s)\)/.exec(task.statusNote || '');
        return t('noteQueueStagger') + (m ? ' (' + m[1] + ')' : '');
      }
      if (task.waitReason === 'weekly_blocked') return t('noteWeeklyBlocked');
      return task.statusNote || '';
    }

    async function postApi(path, body = {}) {
      const token = window.sidecar?.token || '';
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['X-Sidecar-Token'] = token;
      const res = await (window.sidecar?.fetch || fetch)(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      return res.json();
    }

    function currentConversationId() {
      return window.sidecar?.conversationId || new URLSearchParams(location.search).get('conversationId') || '';
    }

    function barColor(pct) {
      return pct <= 10 ? '#ef4444' : pct <= 25 ? '#f59e0b' : '#22c55e';
    }

    function formatHhmmInput(ms) {
      if (!Number.isFinite(ms)) return '';
      const d = new Date(ms);
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }

    function buildSparklineElement(points, analytics, currentPct, lang) {
      if (!Array.isArray(points) || points.length < 2) return null;
      const w = 112;
      const h = 22;
      const pad = 2;
      const minT = points[0].t;
      const maxT = points[points.length - 1].t;
      const spanT = Math.max(1, maxT - minT);

      const coords = points.map((p, i) => {
        const x = spanT > 1
          ? pad + ((p.t - minT) / spanT) * (w - pad * 2)
          : pad + (i / Math.max(1, points.length - 1)) * (w - pad * 2);
        const clampedPct = Math.max(0, Math.min(100, Number(p.pct) || 0));
        const y = h - pad - (clampedPct / 100) * (h - pad * 2);
        return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
      });

      const strokeColor = barColor(currentPct);
      const linePoints = coords.map(([x, y]) => x + ',' + y).join(' ');
      const areaPoints = coords[0][0] + ',' + (h - pad) + ' ' + linePoints + ' ' + coords[coords.length - 1][0] + ',' + (h - pad);
      const lastPt = coords[coords.length - 1];

      const row = document.createElement('div');
      row.className = 'sparkline-row';

      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNs, 'svg');
      svg.setAttribute('class', 'sparkline-svg');
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('aria-hidden', 'true');

      const area = document.createElementNS(svgNs, 'polygon');
      area.setAttribute('points', areaPoints);
      area.setAttribute('fill', strokeColor);
      area.setAttribute('fill-opacity', '0.16');

      const line = document.createElementNS(svgNs, 'polyline');
      line.setAttribute('points', linePoints);
      line.setAttribute('fill', 'none');
      line.setAttribute('stroke', strokeColor);
      line.setAttribute('stroke-width', '1.6');
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('stroke-linejoin', 'round');

      const dot = document.createElementNS(svgNs, 'circle');
      dot.setAttribute('cx', String(lastPt[0]));
      dot.setAttribute('cy', String(lastPt[1]));
      dot.setAttribute('r', '2.1');
      dot.setAttribute('fill', strokeColor);

      svg.append(area, line, dot);
      row.append(svg);

      if (analytics && (analytics.consumedPct > 0 || analytics.resets > 0)) {
        const meta = document.createElement('span');
        meta.className = 'sparkline-meta';
        const parts = [];
        if (analytics.consumedPct > 0) {
          parts.push(t('sparkline24h') + ': -' + analytics.consumedPct + '%');
        }
        if (analytics.resets === 1) {
          parts.push(t('sparklineReset1'));
        } else if (analytics.resets > 1) {
          parts.push(analytics.resets + ' ' + t('sparklineResets'));
        }
        meta.textContent = parts.join(' · ');
        row.append(meta);
      }

      return row;
    }

    // Lightweight 1s local tick: updates countdown labels, widget preview, and live task-editor preview.
    function tickLocalCountdowns() {
      if (!lastOverview || document.hidden) return;
      const nowMs = Date.now();
      const lang = currentLang();
      for (const el of document.querySelectorAll('[data-cd-target]')) {
        const target = Number(el.dataset.cdTarget);
        if (!Number.isFinite(target) || target <= 0) continue;
        const mode = el.dataset.cdMode || 'countdown';
        const cd = formatCountdown(target, nowMs, lang) || '—';
        if (mode === 'timer') {
          el.textContent = cd + ' · ' + formatLocalResetClock(target, nowMs, lang);
        } else {
          el.textContent = cd;
        }
      }
      if (editingTaskId && typeof updateEditPromptPreview === 'function') {
        updateEditPromptPreview();
      }
      if (activeTab === 'widget') {
        renderPreviewWidget(getEffectiveWidget(lastOverview.settings), lastOverview);
      }
    }
