    // Main sidebar view rendering, task editor (+ live prompt preview), settings controls, and bootstrap.

    function renderPromptPresetChips(lang, customPresets = []) {
      const sig = lang + '|' + JSON.stringify(customPresets || []);
      if (lastRenderedPresetsSig === sig) return;
      lastRenderedPresetsSig = sig;
      const builtins = PROMPT_PRESETS[lang] || PROMPT_PRESETS.en;
      const customs = Array.isArray(customPresets) ? customPresets : [];

      const defaultWrap = document.getElementById('default-prompt-presets');
      defaultWrap.innerHTML = '';
      for (const p of builtins) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip-btn';
        btn.textContent = p.label;
        btn.title = p.prompt;
        btn.addEventListener('click', async () => {
          promptDirty = false;
          document.getElementById('set-resumePrompt').value = p.prompt;
          await postApi('/api/settings', { resumePrompt: p.prompt });
          flashSaved();
          void refresh();
        });
        defaultWrap.append(btn);
      }
      for (const p of customs) {
        const chip = document.createElement('span');
        chip.className = 'chip-btn custom-preset-chip';
        const pick = document.createElement('span');
        pick.textContent = p.label;
        pick.title = p.prompt;
        pick.addEventListener('click', async () => {
          promptDirty = false;
          document.getElementById('set-resumePrompt').value = p.prompt;
          await postApi('/api/settings', { resumePrompt: p.prompt });
          flashSaved();
          void refresh();
        });
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'custom-preset-del';
        del.textContent = '×';
        del.title = t('deletePresetTitle');
        del.addEventListener('click', async e => {
          e.stopPropagation();
          const current = Array.isArray(lastOverview?.settings?.customPromptPresets)
            ? lastOverview.settings.customPromptPresets
            : [];
          const next = current.filter(item => item.id !== p.id);
          await postApi('/api/settings', { customPromptPresets: next });
          void refresh();
        });
        chip.append(pick, del);
        defaultWrap.append(chip);
      }

      const editWrap = document.getElementById('edit-prompt-presets');
      editWrap.innerHTML = '';
      for (const p of [...builtins, ...customs]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip-btn';
        btn.textContent = p.label;
        btn.title = p.prompt;
        btn.addEventListener('click', () => {
          document.getElementById('edit-task-prompt').value = p.prompt;
          updateEditPromptPreview();
        });
        editWrap.append(btn);
      }
    }

    function syncEditLoopButtons() {
      for (const btn of document.querySelectorAll('#edit-loop-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.eloop === editLoopMode);
      }
      document.getElementById('edit-cycles-wrap').style.opacity = editLoopMode === 'until_done' ? '1' : '0.45';
      updateEditPromptPreview();
    }

    function updateEditPromptPreview(explicitTask = null) {
      const previewEl = document.getElementById('edit-prompt-preview');
      const metaEl = document.getElementById('edit-prompt-preview-meta');
      if (!previewEl) return;

      const armed = Array.isArray(lastOverview?.armedTasks) ? lastOverview.armedTasks : [];
      const item = explicitTask || (editingTaskId ? armed.find(tItem => tItem.conversationId === editingTaskId) : null);
      const rawPrompt = document.getElementById('edit-task-prompt').value;
      const selectedGroup = document.getElementById('edit-task-group').value || item?.quotaGroup || '';
      const matchedGroup = (lastOverview?.quotaGroups || []).find(g => g.displayName === selectedGroup);
      const maxCyclesVal = Number(document.getElementById('edit-task-maxCycles').value) || item?.maxCycles || 3;
      const lang = currentLang();
      const nowMs = Date.now();

      const expanded = expandResumePrompt(rawPrompt, {
        ...(item || {}),
        quotaGroup: selectedGroup,
        quotaGroupShort: matchedGroup?.shortName || item?.quotaGroupShort || selectedGroup,
        loopMode: editLoopMode,
        maxCycles: maxCyclesVal,
        nowMs,
        language: lang,
      });

      previewEl.textContent = expanded;

      if (metaEl) {
        const hasHandoffVar = /\{handoff\}/i.test(rawPrompt);
        const hasSavedHandoff = Boolean(formatHandoff(item?.handoff, lang));
        if (hasSavedHandoff) {
          metaEl.hidden = false;
          metaEl.className = 'prompt-preview-meta ok';
          metaEl.textContent = '✓ ' + t('promptPreviewHasHandoff');
        } else if (hasHandoffVar) {
          metaEl.hidden = false;
          metaEl.className = 'prompt-preview-meta';
          metaEl.textContent = t('promptPreviewNoHandoff');
        } else {
          metaEl.hidden = true;
        }
      }
    }

    function openTaskEditor(item, groups) {
      editingTaskId = item.conversationId;
      editLoopMode = item.loopMode === 'until_done' ? 'until_done' : 'once';
      editScheduleDirty = false;
      editClearSchedule = false;

      document.getElementById('edit-task-title').textContent = (t('editBtn') + ': ') + (item.title || item.conversationId.slice(0, 8));

      const sel = document.getElementById('edit-task-group');
      sel.innerHTML = '';
      const seen = new Set();
      const addOpt = (val, label) => {
        if (!val || seen.has(val)) return;
        seen.add(val);
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label || val;
        sel.append(opt);
      };
      for (const g of groups || []) {
        addOpt(g.displayName, g.shortName ? g.shortName + ' (' + g.displayName + ')' : g.displayName);
      }
      if (item.quotaGroup) addOpt(item.quotaGroup, item.quotaGroupShort || item.quotaGroup);
      if (item.quotaGroup) sel.value = item.quotaGroup;

      document.getElementById('edit-task-maxCycles').value = String(item.maxCycles || 3);
      document.getElementById('edit-task-schedule-time').value = formatHhmmInput(item.scheduledAtMs || item.snoozedUntilMs);
      document.getElementById('edit-task-prompt').value = item.resumePrompt || lastOverview?.settings?.resumePrompt || '';
      document.getElementById('edit-task-feedback').hidden = true;
      syncEditLoopButtons();
      updateEditPromptPreview(item);

      document.getElementById('task-editor-box').hidden = false;
    }

    function closeTaskEditor(rerender = true) {
      editingTaskId = null;
      editScheduleDirty = false;
      editClearSchedule = false;
      document.getElementById('task-editor-box').hidden = true;
      if (rerender && lastOverview) render(lastOverview);
    }

    function syncTelegramRowVisibility() {
      const typeVal = document.getElementById('set-webhookType').value;
      const urlVal = document.getElementById('set-webhookUrl').value || '';
      const isTg = typeVal === 'telegram' || (typeVal === 'auto' && /api\.telegram\.org/i.test(urlVal));
      document.getElementById('row-telegram-chatid').hidden = !isTg;
    }

    function resetClearQueueConfirm() {
      clearQueueArmed = false;
      if (clearQueueConfirmTimer) {
        clearTimeout(clearQueueConfirmTimer);
        clearQueueConfirmTimer = null;
      }
      const btn = document.getElementById('btn-clear-queue');
      if (btn) btn.textContent = t('clearQueue');
    }

    function render(data) {
      if (!data) return;
      if (data.uiVersion && data.uiVersion !== UI_VERSION_EXPECTED) {
        location.reload();
        return;
      }
      lastOverview = data;
      applyI18n();
      const lang = currentLang();
      renderPromptPresetChips(lang, data.settings?.customPromptPresets || []);
      const nowMs = Date.now();

      // Topbar status pills (Wake Lock, Battery-paused Wake Lock, Quiet Hours, CDP)
      document.getElementById('wakelock-pill').hidden = !data.wakeLockActive;
      document.getElementById('wakelock-battery-pill').hidden = !(
        !data.wakeLockActive &&
        data.wakeLockStatus?.releasedForBattery
      );
      const qPill = document.getElementById('quiet-pill');
      qPill.hidden = !data.quietHoursActive;
      if (data.quietHoursActive) {
        const endTxt = data.settings?.quietHoursEnd || '';
        document.getElementById('quiet-pill-text').textContent = t('quietPill') + (endTxt ? ' ' + endTxt : '');
      }

      const cdpOk = data.cdpStatus === 'ok';
      document.getElementById('cdp-dot').className = 'status-dot' + (cdpOk ? '' : ' warn');
      document.getElementById('cdp-label').textContent = cdpOk ? t('cdpConnected') : t('cdpSidebarOnly');
      document.getElementById('cdp-notice').hidden = cdpOk || data.cdpStatus === 'unknown' || data.settings?.showInlineCheckbox === false;

      // Active conversation card
      const active = data.active || {};
      const convId = active.conversationId || currentConversationId();
      const modelTag = document.getElementById('active-model');
      if (active.modelName) {
        modelTag.hidden = false;
        modelTag.textContent = active.modelName;
      } else {
        modelTag.hidden = true;
      }
      document.getElementById('no-conv').hidden = Boolean(convId);
      const card = document.getElementById('conv-card');
      card.hidden = !convId;
      if (convId) {
        const isArmed = Boolean(active.isArmed);
        const isStandby = isArmed && active.task?.status === 'standby';
        const isPaused = isArmed && active.task?.status === 'paused';
        card.dataset.armed = String(isArmed);
        card.dataset.paused = String(isPaused);
        document.getElementById('active-checkbox').checked = isArmed;
        const cdEl = document.getElementById('active-countdown');
        if (isArmed && !isStandby && !isPaused && active.targetResetAtMs) {
          cdEl.hidden = false;
          cdEl.dataset.cdTarget = String(active.targetResetAtMs);
          cdEl.dataset.cdMode = 'countdown';
          cdEl.textContent = formatCountdown(active.targetResetAtMs, nowMs, lang) || '—';
        } else if (isPaused) {
          cdEl.hidden = false;
          delete cdEl.dataset.cdTarget;
          cdEl.textContent = t('pausedBadge');
        } else {
          cdEl.hidden = true;
          delete cdEl.dataset.cdTarget;
        }
        const win = localizeWindow(active.blockingWindow);
        const group = active.matchedGroup?.shortName ? ' (' + active.matchedGroup.shortName + ')' : '';
        const localizedActiveNote = localizeTaskNote(active.task, nowMs, lang);
        const parts = [];
        if (isPaused) {
          parts.push(localizedActiveNote || t('pausedBadge'));
        } else if (isStandby) {
          parts.push(t('standbyStatus') + group);
        } else if (isArmed) {
          parts.push(localizedActiveNote || (t('waitingFor') + ': ' + win + group));
          if (active.targetResetAtMs) parts.push('~' + formatLocalResetClock(active.targetResetAtMs, nowMs, lang));
        } else if (active.targetResetAtMs) {
          parts.push(win + group + ' · ' + t('resetIn') + ' ' + formatCountdown(active.targetResetAtMs, nowMs, lang) + ' (~' + formatLocalResetClock(active.targetResetAtMs, nowMs, lang) + ')');
        } else {
          parts.push(t('readyToArm'));
        }
        document.getElementById('active-status').textContent = parts.join(' · ');

        const gitWarnBox = document.getElementById('active-git-warn');
        gitWarnBox.hidden = !isPaused;
        if (isPaused) {
          document.getElementById('active-git-warn-text').textContent = localizedActiveNote || t('pausedBadge');
        }

        const loopBtn = document.getElementById('btn-active-loop');
        const loopMode = active.task?.loopMode || data.settings?.defaultLoopMode || 'once';
        const maxCyc = active.task?.maxCycles || data.settings?.defaultMaxCycles || 3;
        const doneCyc = active.task?.cyclesCompleted || 0;
        loopBtn.textContent = loopMode === 'until_done' ? ('∞ ' + doneCyc + '/' + maxCyc) : '1×';
        loopBtn.classList.toggle('active', loopMode === 'until_done');

        document.getElementById('active-actions').hidden = !isArmed && !active.hasQuotaError;
        const hasTimer = Boolean(active.task?.scheduledAtMs || active.task?.snoozedUntilMs);
        document.getElementById('btn-schedule-clear').hidden = !hasTimer;
        const showSched = scheduleRowOpen || hasTimer;
        document.getElementById('active-schedule-row').hidden = !showSched;
        document.getElementById('btn-toggle-schedule').classList.toggle('active', showSched);
      }

      // Quota groups (clean 2-column cards + burn rate forecast + toggleable 24h sparklines)
      const qList = document.getElementById('quota-list');
      const groups = Array.isArray(data.quotaGroups) ? data.quotaGroups : [];
      const chartsBtn = document.getElementById('btn-toggle-charts');
      chartsBtn.classList.toggle('active', showQuotaCharts);
      chartsBtn.title = t('toggleChartsTitle');
      document.getElementById('quota-updated').textContent = data.quotaFetchedAtMs
        ? new Date(data.quotaFetchedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '';
      if (!groups.length) {
        qList.className = 'empty';
        qList.textContent = t('noQuotaData');
      } else {
        qList.className = 'quota-grid' + (showQuotaCharts ? ' show-charts' : '');
        qList.innerHTML = '';
        for (const g of groups) {
          const tile = document.createElement('div');
          tile.className = 'quota-tile';

          const minPct = Math.min(...(g.buckets || []).map(b => b.remainingPct));
          const head = document.createElement('div');
          head.className = 'quota-tile-head';
          const nameSpan = document.createElement('span');
          nameSpan.textContent = g.shortName || g.displayName;
          const pill = document.createElement('span');
          pill.className = 'badge ' + (minPct <= 0 ? 'danger' : minPct <= 25 ? '' : 'ok');
          pill.textContent = minPct <= 0 ? t('quotaExhausted') : minPct <= 25 ? t('quotaLow') : t('quotaOk');
          head.append(nameSpan, pill);
          tile.append(head);

          for (const b of g.buckets || []) {
            const block = document.createElement('div');
            block.className = 'bucket-block';
            const hdr = document.createElement('div');
            hdr.className = 'bucket-header';
            const lbl = document.createElement('span');
            lbl.className = 'bucket-label';
            lbl.textContent = b.window === 'weekly' ? t('weekly') : b.window === '5h' ? t('fiveHours') : b.displayName;

            const vals = document.createElement('span');
            vals.className = 'bucket-values';
            const pct = document.createElement('span');
            pct.className = 'bucket-pct';
            pct.textContent = b.remainingPct + '%';
            const timer = document.createElement('span');
            timer.className = 'bucket-timer';
            if (b.resetAtMs) {
              timer.dataset.cdTarget = String(b.resetAtMs);
              timer.dataset.cdMode = 'timer';
              timer.textContent = formatCountdown(b.resetAtMs, nowMs, lang) + ' · ' + formatLocalResetClock(b.resetAtMs, nowMs, lang);
            }
            vals.append(pct, timer);
            hdr.append(lbl, vals);

            const track = document.createElement('div');
            track.className = 'bar-track';
            const fill = document.createElement('div');
            fill.className = 'bar-fill';
            fill.style.width = b.remainingPct + '%';
            fill.style.background = barColor(b.remainingPct);
            track.append(fill);

            block.append(hdr, track);

            if (b.burnRate && b.burnRate.etaMs) {
              const burnEl = document.createElement('div');
              const urgent = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 25;
              const warning = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 90;
              burnEl.className = 'bucket-burn' + (urgent ? ' danger' : warning ? ' warn' : '');
              const etaStr = formatDurationShort(b.burnRate.etaMs, lang);
              const paceStr = '-' + b.burnRate.pctPerHour + '%/' + (lang === 'ru' ? 'ч' : 'h');
              if (b.burnRate.willExhaustBeforeReset) {
                burnEl.textContent = t('burnEtaPrefix') + etaStr + (t('burnEtaSuffix') ? ' ' + t('burnEtaSuffix') : '') + ' · ' + paceStr;
              } else {
                burnEl.textContent = t('burnSafePrefix') + ' ' + paceStr;
              }
              block.append(burnEl);
            }

            const sparkEl = buildSparklineElement(b.sparkline, b.analytics, b.remainingPct, lang);
            if (sparkEl) block.append(sparkEl);

            tile.append(block);
          }
          qList.append(tile);
        }
      }

      // Armed queue (priority order, ↑/↓, snooze +15m/+1h, loop toggle, edit, unpause, cancel + bulk actions)
      const armed = Array.isArray(data.armedTasks) ? data.armedTasks : [];
      document.getElementById('armed-count').textContent = String(armed.length);
      document.getElementById('queue-mode-badge').hidden = data.settings?.queueMode !== 'sequential';
      const tabBadge = document.getElementById('tab-armed-badge');
      tabBadge.hidden = armed.length === 0;
      tabBadge.textContent = String(armed.length);

      const pauseAllBtn = document.getElementById('btn-pause-all');
      const clearQueueBtn = document.getElementById('btn-clear-queue');
      pauseAllBtn.hidden = armed.length === 0;
      clearQueueBtn.hidden = armed.length === 0;
      if (armed.length > 0) {
        const allPaused = armed.every(item => item.status === 'paused');
        pauseAllBtn.textContent = allPaused ? t('resumeAll') : t('pauseAll');
        pauseAllBtn.dataset.mode = allPaused ? 'unpause' : 'pause';
        if (!clearQueueArmed) clearQueueBtn.textContent = t('clearQueue');
      } else {
        resetClearQueueConfirm();
      }

      const editingItem = editingTaskId ? armed.find(item => item.conversationId === editingTaskId) : null;
      if (editingTaskId && !editingItem) {
        closeTaskEditor(false);
      } else if (editingItem) {
        document.getElementById('edit-task-title').textContent = (t('editBtn') + ': ') + (editingItem.title || editingItem.conversationId.slice(0, 8));
        updateEditPromptPreview(editingItem);
      }

      const aList = document.getElementById('armed-list');
      if (!armed.length) {
        aList.className = 'empty';
        aList.textContent = t('noArmed');
      } else {
        aList.className = '';
        aList.innerHTML = '';
        armed.forEach((item, idx) => {
          const isItemStandby = item.status === 'standby';
          const isItemPaused = item.status === 'paused';
          const row = document.createElement('div');
          row.className = 'row-item' + (isItemPaused ? ' is-paused' : '') + (editingTaskId === item.conversationId ? ' is-editing' : '');

          if (armed.length > 1) {
            const prio = document.createElement('div');
            prio.className = 'row-priority';
            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.className = 'prio-btn';
            upBtn.textContent = '▲';
            upBtn.disabled = idx === 0;
            upBtn.addEventListener('click', async () => {
              await postApi('/api/reorder-task', { conversationId: item.conversationId, direction: 'up' });
              void refresh();
            });
            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.className = 'prio-btn';
            downBtn.textContent = '▼';
            downBtn.disabled = idx === armed.length - 1;
            downBtn.addEventListener('click', async () => {
              await postApi('/api/reorder-task', { conversationId: item.conversationId, direction: 'down' });
              void refresh();
            });
            prio.append(upBtn, downBtn);
            row.append(prio);
          }

          const effectiveTarget = Math.max(item.targetResetAtMs || 0, item.snoozedUntilMs || 0, item.scheduledAtMs || 0) || null;
          const main = document.createElement('div');
          main.className = 'row-main';
          const title = document.createElement('div');
          title.className = 'row-title';
          title.textContent = item.title || item.conversationId.slice(0, 8);
          const sub = document.createElement('div');
          sub.className = 'row-sub' + (isItemPaused ? ' warn' : '');
          const localizedItemNote = localizeTaskNote(item, nowMs, lang);
          if (isItemPaused) {
            sub.textContent = localizedItemNote || t('pausedBadge');
          } else if (isItemStandby) {
            sub.textContent = [item.quotaGroupShort || item.modelName, t('standbyStatus')].filter(Boolean).join(' · ');
          } else {
            sub.textContent = [
              item.quotaGroupShort || item.modelName,
              item.blockingWindow && item.blockingWindow !== 'none' ? localizeWindow(item.blockingWindow) : '',
              effectiveTarget ? '~' + formatLocalResetClock(effectiveTarget, nowMs, lang) : '',
              localizedItemNote,
            ].filter(Boolean).join(' · ');
          }
          main.append(title, sub);

          const right = document.createElement('div');
          right.className = 'row-right';

          const badge = document.createElement('span');
          badge.className = 'badge' + (isItemPaused ? ' warn' : isItemStandby ? ' muted' : '');
          if (isItemPaused) {
            badge.textContent = t('pausedBadge');
          } else if (isItemStandby) {
            badge.textContent = t('standbyBadge');
          } else if (effectiveTarget) {
            badge.dataset.cdTarget = String(effectiveTarget);
            badge.dataset.cdMode = 'countdown';
            badge.textContent = formatCountdown(effectiveTarget, nowMs, lang);
          } else {
            badge.textContent = item.status;
          }
          right.append(badge);

          if (!isItemStandby) {
            const snoozeGroup = document.createElement('span');
            snoozeGroup.className = 'snooze-group';
            for (const [mins, labelKey] of [[15, 'snooze15m'], [60, 'snooze1h']]) {
              const sBtn = document.createElement('button');
              sBtn.type = 'button';
              sBtn.className = 'btn xs';
              sBtn.textContent = t(labelKey);
              sBtn.addEventListener('click', async () => {
                await postApi('/api/snooze-task', { conversationId: item.conversationId, minutes: mins });
                void refresh();
              });
              snoozeGroup.append(sBtn);
            }
            right.append(snoozeGroup);
          }

          const loopBtn = document.createElement('button');
          loopBtn.type = 'button';
          loopBtn.className = 'btn sm' + (item.loopMode === 'until_done' ? ' active' : '');
          loopBtn.textContent = item.loopMode === 'until_done'
            ? ('∞ ' + (item.cyclesCompleted || 0) + '/' + (item.maxCycles || 3))
            : '1×';
          loopBtn.addEventListener('click', async () => {
            const nextMode = item.loopMode === 'until_done' ? 'once' : 'until_done';
            await postApi('/api/update-task', { conversationId: item.conversationId, loopMode: nextMode });
            void refresh();
          });
          right.append(loopBtn);

          if (isItemPaused) {
            const unpauseBtn = document.createElement('button');
            unpauseBtn.type = 'button';
            unpauseBtn.className = 'btn sm warn';
            unpauseBtn.textContent = t('unpauseBtn');
            unpauseBtn.addEventListener('click', async () => {
              await postApi('/api/unpause-task', { conversationId: item.conversationId });
              void refresh();
            });
            right.append(unpauseBtn);
          }

          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'btn sm' + (editingTaskId === item.conversationId ? ' active' : '');
          editBtn.textContent = '✎';
          editBtn.title = t('editBtn');
          editBtn.addEventListener('click', () => {
            if (editingTaskId === item.conversationId) {
              closeTaskEditor(false);
            } else {
              openTaskEditor(item, groups);
            }
            render(lastOverview);
          });
          right.append(editBtn);

          if (window.sidecar?.ui?.toggleConversation) {
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'btn sm';
            openBtn.textContent = t('open');
            openBtn.addEventListener('click', () => window.sidecar.ui.toggleConversation(item.conversationId));
            right.append(openBtn);
          }

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn sm danger';
          cancelBtn.textContent = t('cancel');
          cancelBtn.addEventListener('click', async () => {
            await postApi('/api/disarm', { conversationId: item.conversationId });
            void refresh();
          });
          right.append(cancelBtn);

          row.append(main, right);
          aList.append(row);
        });
      }

      // Sync Recent Conversations view with latest armed state and language
      renderRecentConversations();

      // History + Stats + Localized Reasons + Clear button
      const hist = Array.isArray(data.history) ? data.history.slice(0, 10) : [];
      document.getElementById('btn-clear-history').hidden = hist.length === 0;

      const statsEl = document.getElementById('history-stats');
      const totalResumed = Number(data.stats?.totalResumed || 0);
      const totalSavedMs = Number(data.stats?.totalSavedWaitMs || 0);
      if (totalResumed > 0) {
        statsEl.hidden = false;
        statsEl.textContent = t('statsResumed') + ': ' + totalResumed + ' · ' + t('statsSaved') + ': ' + formatDurationShort(totalSavedMs, lang);
      } else {
        statsEl.hidden = true;
      }

      const hList = document.getElementById('history-list');
      if (!hist.length) {
        hList.className = 'empty';
        hList.textContent = t('noHistory');
      } else {
        hList.className = '';
        hList.innerHTML = '';
        for (const h of hist) {
          const row = document.createElement('div');
          row.className = 'row-item';
          const main = document.createElement('div');
          main.className = 'row-main';
          const title = document.createElement('div');
          title.className = 'row-title';
          title.textContent = h.title || h.conversationId.slice(0, 8);
          const sub = document.createElement('div');
          sub.className = 'row-sub';
          const cyclePart = h.maxCycles > 1 && h.cycle ? ('#' + h.cycle + '/' + h.maxCycles) : '';
          sub.textContent = [
            localizeReason(h.reason),
            h.quotaGroup,
            cyclePart,
            formatLocalResetClock(h.finishedAtMs, nowMs, lang),
          ].filter(Boolean).join(' · ');
          main.append(title, sub);

          const badge = document.createElement('span');
          badge.className = 'badge ' + (h.status === 'resumed' || h.status === 'completed' ? 'ok' : h.status === 'failed' ? 'danger' : 'muted');
          badge.textContent = localizeStatus(h.status);
          row.append(main, badge);
          hList.append(row);
        }
      }

      // Sync Settings Controls (with progressive disclosure: hide inactive sub-options)
      const s = data.settings || {};
      for (const k of [
        'autoArmByDefault',
        'showInlineCheckbox',
        'showSidebarButton',
        'verifyQuotaBeforeResume',
        'notifyOnResume',
        'queueWaitForIdle',
        'quietHoursEnabled',
        'gitGuardEnabled',
        'keepAwakeOn5h',
        'keepAwakeAcOnly',
        'lowQuotaWarningEnabled',
        'gracefulCheckpointEnabled',
        'webhookEnabled',
      ]) {
        const input = document.getElementById('set-' + k);
        if (input && document.activeElement !== input) input.checked = Boolean(s[k]);
      }

      // Auto-arm scope (shown only when auto-arm is enabled)
      const scopeVal = s.autoArmScope || 'all';
      document.getElementById('row-autoArmScope').hidden = !s.autoArmByDefault;
      for (const btn of document.querySelectorAll('#auto-arm-scope-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.armscope === scopeVal);
      }

      // Queue execution mode & stagger (stagger row shown only in sequential mode)
      const qMode = s.queueMode || 'parallel';
      for (const btn of document.querySelectorAll('#queue-mode-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.qmode === qMode);
      }
      document.getElementById('row-seq-options').hidden = qMode !== 'sequential';
      const staggerInput = document.getElementById('set-queueStaggerSec');
      if (staggerInput && document.activeElement !== staggerInput) staggerInput.value = String(s.queueStaggerSec ?? 15);

      // Default loop mode & max cycles (cycles shown only in ∞ mode)
      const dLoop = s.defaultLoopMode || 'once';
      for (const btn of document.querySelectorAll('#default-loop-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.dloop === dLoop);
      }
      document.getElementById('row-default-cycles').hidden = dLoop !== 'until_done';
      const cycInput = document.getElementById('set-defaultMaxCycles');
      if (cycInput && document.activeElement !== cycInput) cycInput.value = String(s.defaultMaxCycles ?? 3);

      // Quiet hours times (shown only when quiet hours enabled)
      document.getElementById('row-quiet-times').hidden = !s.quietHoursEnabled;
      const qStart = document.getElementById('set-quietHoursStart');
      if (qStart && document.activeElement !== qStart) qStart.value = s.quietHoursStart || '23:00';
      const qEnd = document.getElementById('set-quietHoursEnd');
      if (qEnd && document.activeElement !== qEnd) qEnd.value = s.quietHoursEnd || '08:00';

      // Battery-aware wake lock sub-toggle (shown only when Keep OS awake is enabled)
      document.getElementById('row-keepAwakeAcOnly').hidden = !s.keepAwakeOn5h;

      // Low-quota warning % (shown only when low-quota warning is enabled)
      document.getElementById('row-low-warn-pct').hidden = !s.lowQuotaWarningEnabled;
      const lowPctInput = document.getElementById('set-lowQuotaWarningPct');
      if (lowPctInput && document.activeElement !== lowPctInput) lowPctInput.value = String(s.lowQuotaWarningPct ?? 15);

      // Graceful checkpoint thresholds (shown only when graceful checkpoint is enabled)
      document.getElementById('row-checkpoint-thresholds').hidden = s.gracefulCheckpointEnabled === false;
      const cpPctInput = document.getElementById('set-gracefulCheckpointPct');
      if (cpPctInput && document.activeElement !== cpPctInput) cpPctInput.value = String(s.gracefulCheckpointPct ?? 5);
      const cpEtaInput = document.getElementById('set-gracefulCheckpointEtaMin');
      if (cpEtaInput && document.activeElement !== cpEtaInput) cpEtaInput.value = String(s.gracefulCheckpointEtaMin ?? 3);

      // Webhook settings & per-event filters (shown only when webhook is enabled)
      document.getElementById('webhook-config-box').hidden = !s.webhookEnabled;
      const whType = document.getElementById('set-webhookType');
      if (whType && !webhookDirty && document.activeElement !== whType) whType.value = s.webhookType || 'auto';
      const whUrl = document.getElementById('set-webhookUrl');
      if (whUrl && !webhookDirty && document.activeElement !== whUrl) whUrl.value = s.webhookUrl || '';
      const whChat = document.getElementById('set-webhookTelegramChatId');
      if (whChat && !webhookDirty && document.activeElement !== whChat) whChat.value = s.webhookTelegramChatId || '';
      const whEvents = s.webhookEvents || {};
      for (const cb of document.querySelectorAll('#webhook-events-grid [data-whevent]')) {
        const key = cb.dataset.whevent;
        if (document.activeElement !== cb) {
          cb.checked = Object.prototype.hasOwnProperty.call(whEvents, key) ? Boolean(whEvents[key]) : key !== 'armed';
        }
      }
      syncTelegramRowVisibility();

      // Buffer & language
      const buf = Number(s.resetBufferSec ?? 15);
      const bufInput = document.getElementById('set-resetBufferSec');
      if (bufInput && document.activeElement !== bufInput) bufInput.value = String(buf);
      for (const btn of document.querySelectorAll('#buffer-presets .seg-opt')) {
        btn.classList.toggle('active', Number(btn.dataset.buffer) === buf);
      }

      const langVal = s.language || 'auto';
      for (const btn of document.querySelectorAll('#lang-picker .seg-opt')) {
        btn.classList.toggle('active', btn.dataset.lang === langVal);
      }

      const promptEl = document.getElementById('set-resumePrompt');
      if (promptEl && !promptDirty && document.activeElement !== promptEl) promptEl.value = s.resumePrompt || '';

      renderWidgetStudio(s, data);
    }

    function formatConvTime(ms, nowMs, lang) {
      if (!Number.isFinite(ms) || ms <= 0) return '';
      const ageMs = nowMs - ms;
      if (ageMs >= 0 && ageMs <= 6 * 24 * 3600_000) {
        return formatLocalResetClock(ms, nowMs, lang);
      }
      try {
        return new Date(ms).toLocaleDateString(lang === 'ru' ? 'ru-RU' : undefined, { month: 'short', day: 'numeric' });
      } catch {
        return formatLocalResetClock(ms, nowMs, lang);
      }
    }

    function flashConvFeedback(text, isError = false) {
      const el = document.getElementById('conv-bulk-feedback');
      if (!el) return;
      el.className = 'save-feedback' + (isError ? ' err' : '');
      el.textContent = text;
      el.hidden = false;
      clearTimeout(convFeedbackTimer);
      convFeedbackTimer = setTimeout(() => { el.hidden = true; }, 2400);
    }

    function renderRecentConversations() {
      const listEl = document.getElementById('recent-conv-list');
      const armAllBtn = document.getElementById('btn-arm-all-limited');
      const armSelBtn = document.getElementById('btn-arm-selected');
      const limitedBadge = document.getElementById('conv-limited-count');
      if (!listEl) return;

      const armedIds = new Set((lastOverview?.armedTasks || []).map(item => item.conversationId));
      const rawItems = Array.isArray(lastConversationsData?.conversations) ? lastConversationsData.conversations : [];
      const items = rawItems.map(c => ({
        ...c,
        isArmed: armedIds.has(c.conversationId) || Boolean(c.isArmed && !lastOverview),
      }));

      // Drop selected IDs that are no longer present or are already armed.
      const validSelectable = new Set(items.filter(c => !c.isArmed).map(c => c.conversationId));
      for (const id of [...selectedConvIds]) {
        if (!validSelectable.has(id)) selectedConvIds.delete(id);
      }

      const limitedCount = items.filter(c => c.hasQuotaError).length;
      const limitedUnarmedCount = items.filter(c => c.hasQuotaError && !c.isArmed).length;

      limitedBadge.hidden = limitedCount === 0;
      limitedBadge.textContent = String(limitedCount);

      const tabLimitedBadge = document.getElementById('tab-limited-badge');
      tabLimitedBadge.hidden = limitedUnarmedCount === 0;
      tabLimitedBadge.textContent = String(limitedUnarmedCount);

      armAllBtn.hidden = limitedUnarmedCount === 0;
      if (limitedUnarmedCount > 0) {
        armAllBtn.textContent = t('armAllLimitedBtn') + ' (' + limitedUnarmedCount + ')';
      }

      armSelBtn.hidden = selectedConvIds.size === 0;
      if (selectedConvIds.size > 0) {
        armSelBtn.textContent = t('armSelectedBtn') + ' (' + selectedConvIds.size + ')';
      }

      const nowMs = Date.now();
      const lang = currentLang();
      const visible = convFilter === 'limited' ? items.filter(c => c.hasQuotaError) : items;
      if (!lastConversationsData) {
        const loadingSig = 'loading|' + lang;
        if (lastRenderedRecentSig !== loadingSig) {
          lastRenderedRecentSig = loadingSig;
          listEl.className = 'empty';
          listEl.textContent = t('loadingRecentChats');
        }
        return;
      }
      if (!visible.length) {
        const emptySig = 'empty|' + lang + '|' + convFilter;
        if (lastRenderedRecentSig !== emptySig) {
          lastRenderedRecentSig = emptySig;
          listEl.className = 'empty';
          listEl.textContent = convFilter === 'limited' ? t('noLimitedChats') : t('noRecentChats');
        }
        return;
      }

      const canOpen = Boolean(window.sidecar?.ui?.toggleConversation);
      const sliced = visible.slice(0, 20);
      const renderedRows = sliced.map(c => ({
        c,
        titleText: c.title || c.conversationId.slice(0, 8),
        subText: [
          c.quotaGroupShort || c.modelName,
          c.runState === 'RUN_STATE_RUNNING' ? t('runStateRunning') : '',
          c.updateTimeMs ? formatConvTime(c.updateTimeMs, nowMs, lang) : '',
        ].filter(Boolean).join(' · '),
      }));
      const renderSig = JSON.stringify([
        lang,
        convFilter,
        canOpen,
        renderedRows.map(r => [
          r.c.conversationId,
          r.titleText,
          r.subText,
          Boolean(r.c.hasQuotaError),
          Boolean(r.c.isArmed),
        ]),
      ]);

      // Avoid tearing down DOM rows on unchanged 4s polls or checkbox toggles (preserves focus & in-flight buttons).
      if (lastRenderedRecentSig === renderSig) {
        for (const cb of listEl.querySelectorAll?.('.conv-select-check') || []) {
          if (cb.dataset?.convSelectId) {
            cb.checked = selectedConvIds.has(cb.dataset.convSelectId);
          }
        }
        for (const btn of listEl.querySelectorAll?.('[data-conv-arm-id]') || []) {
          if (btn.dataset?.convArmId) {
            btn.disabled = armingConvIds.has(btn.dataset.convArmId);
          }
        }
        return;
      }
      lastRenderedRecentSig = renderSig;

      listEl.className = '';
      listEl.innerHTML = '';

      for (const { c, titleText, subText } of renderedRows) {
        const row = document.createElement('div');
        row.className = 'row-item' + (c.hasQuotaError ? ' is-limited' : '');

        if (!c.isArmed) {
          const check = document.createElement('input');
          check.type = 'checkbox';
          check.className = 'conv-select-check';
          check.dataset.convSelectId = c.conversationId;
          check.checked = selectedConvIds.has(c.conversationId);
          check.addEventListener('change', () => {
            if (check.checked) selectedConvIds.add(c.conversationId);
            else selectedConvIds.delete(c.conversationId);
            renderRecentConversations();
          });
          row.append(check);
        }

        const main = document.createElement('div');
        main.className = 'row-main';
        const title = document.createElement('div');
        title.className = 'row-title';
        title.textContent = titleText;
        const sub = document.createElement('div');
        sub.className = 'row-sub';
        sub.textContent = subText;
        main.append(title, sub);

        const right = document.createElement('div');
        right.className = 'row-right';

        if (c.hasQuotaError) {
          const limBadge = document.createElement('span');
          limBadge.className = 'badge danger';
          limBadge.textContent = t('quotaLimitedBadge');
          right.append(limBadge);
        }

        if (c.isArmed) {
          const qBadge = document.createElement('span');
          qBadge.className = 'badge ok';
          qBadge.textContent = t('queuedBadge');
          right.append(qBadge);
        } else {
          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'btn xs' + (c.hasQuotaError ? ' primary' : '');
          addBtn.dataset.convArmId = c.conversationId;
          addBtn.textContent = t('queueAddBtn');
          addBtn.disabled = armingConvIds.has(c.conversationId);
          addBtn.addEventListener('click', async () => {
            if (armingConvIds.has(c.conversationId)) return;
            armingConvIds.add(c.conversationId);
            addBtn.disabled = true;
            try {
              const res = await postApi('/api/arm', {
                conversationId: c.conversationId,
                projectId: c.projectId || '',
                title: c.title || '',
                modelName: c.modelName || '',
                quotaGroup: c.quotaGroup || '',
                lastUserInput: c.lastUserInput || '',
                workspacePaths: c.workspacePaths || [],
              });
              if (!res || res.ok === false) {
                flashConvFeedback(t('testFail'), true);
                return;
              }
              selectedConvIds.delete(c.conversationId);
              await Promise.all([refresh(), refreshConversations()]);
            } catch {
              flashConvFeedback(t('testFail'), true);
            } finally {
              armingConvIds.delete(c.conversationId);
              addBtn.disabled = false;
              if (lastConversationsData) renderRecentConversations();
            }
          });
          right.append(addBtn);
        }

        if (canOpen) {
          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'btn xs';
          openBtn.textContent = t('open');
          openBtn.addEventListener('click', () => window.sidecar.ui.toggleConversation(c.conversationId));
          right.append(openBtn);
        }

        row.append(main, right);
        listEl.append(row);
      }
    }

    async function refreshConversations() {
      if (convRefreshInFlight) {
        convRefreshQueued = true;
        return;
      }
      convRefreshInFlight = true;
      convRefreshQueued = false;
      try {
        const res = await postApi('/api/conversations', { limit: 25 });
        if (res && typeof res === 'object' && Array.isArray(res.conversations)) {
          lastConversationsData = res;
          renderRecentConversations();
        }
      } catch {} finally {
        convRefreshInFlight = false;
        if (convRefreshQueued) {
          convRefreshQueued = false;
          void refreshConversations();
        }
      }
    }

    async function refresh() {
      if (refreshInFlight) {
        refreshQueued = true;
        return;
      }
      refreshInFlight = true;
      refreshQueued = false;
      try {
        const data = await postApi('/api/overview', {
          conversationId: currentConversationId(),
          projectId: window.sidecar?.projectId || '',
        });
        render(data);
      } catch {} finally {
        refreshInFlight = false;
        if (refreshQueued) {
          refreshQueued = false;
          void refresh();
        }
      }
    }

    // Top-level 4-Tab Navigation (Monitor · Chats · Widget · Settings)
    for (const btn of document.querySelectorAll('.tab-btn')) {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        for (const b of document.querySelectorAll('.tab-btn')) {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-selected', String(isActive));
        }
        for (const pane of ['main', 'chats', 'widget', 'settings']) {
          document.getElementById('view-' + pane).hidden = activeTab !== pane;
        }
        if (activeTab === 'widget' && lastOverview) {
          renderPreviewWidget(getEffectiveWidget(lastOverview.settings), lastOverview);
        }
        if (activeTab === 'chats') {
          void refreshConversations();
        }
      });
    }

    // Settings Category Sub-tabs (General · Queue & Guards · Prompt · Alerts)
    for (const btn of document.querySelectorAll('#settings-subtabs .subtab-btn')) {
      btn.addEventListener('click', () => {
        activeSettingsTab = btn.dataset.stab || 'general';
        for (const b of document.querySelectorAll('#settings-subtabs .subtab-btn')) {
          b.classList.toggle('active', b === btn);
        }
        for (const pane of ['general', 'safety', 'prompt', 'alerts']) {
          document.getElementById('spane-' + pane).hidden = activeSettingsTab !== pane;
        }
      });
    }

    // Monitor Progressive Disclosures (24h sparklines toggle & Schedule row toggle)
    document.getElementById('btn-toggle-charts').addEventListener('click', () => {
      showQuotaCharts = !showQuotaCharts;
      document.getElementById('btn-toggle-charts').classList.toggle('active', showQuotaCharts);
      const qList = document.getElementById('quota-list');
      if (qList.classList.contains('quota-grid')) {
        qList.classList.toggle('show-charts', showQuotaCharts);
      }
    });

    document.getElementById('btn-toggle-schedule').addEventListener('click', () => {
      scheduleRowOpen = !scheduleRowOpen;
      const hasTimer = Boolean(lastOverview?.active?.task?.scheduledAtMs || lastOverview?.active?.task?.snoozedUntilMs);
      const show = scheduleRowOpen || hasTimer;
      document.getElementById('active-schedule-row').hidden = !show;
      document.getElementById('btn-toggle-schedule').classList.toggle('active', show);
    });

    bindWidgetStudioEvents();

    // Header refresh button
    document.getElementById('btn-refresh-top').addEventListener('click', async () => {
      const btn = document.getElementById('btn-refresh-top');
      btn.classList.add('spinning');
      try {
        await postApi('/api/refresh-quota', {});
        await refresh();
      } catch {} finally {
        setTimeout(() => btn.classList.remove('spinning'), 350);
      }
    });

    // Main conversation controls
    document.getElementById('active-checkbox').addEventListener('change', async e => {
      const convId = currentConversationId();
      if (!convId) return;
      if (e.target.checked) {
        await postApi('/api/arm', { conversationId: convId, projectId: window.sidecar?.projectId || '' });
      } else {
        await postApi('/api/disarm', { conversationId: convId });
      }
      void refresh();
    });

    document.getElementById('btn-active-loop').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      const curMode = lastOverview?.active?.task?.loopMode || lastOverview?.settings?.defaultLoopMode || 'once';
      const nextMode = curMode === 'until_done' ? 'once' : 'until_done';
      if (lastOverview?.active?.task) {
        await postApi('/api/update-task', { conversationId: convId, loopMode: nextMode });
      } else {
        await postApi('/api/arm', { conversationId: convId, projectId: window.sidecar?.projectId || '', loopMode: nextMode });
      }
      void refresh();
    });

    document.getElementById('btn-active-unpause').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      await postApi('/api/unpause-task', { conversationId: convId });
      void refresh();
    });

    document.getElementById('btn-resume-now').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      await postApi('/api/resume-now', { conversationId: convId });
      void refresh();
    });

    // Scheduled launch controls on current conversation
    document.getElementById('btn-schedule-at').addEventListener('click', async () => {
      const convId = currentConversationId();
      const timeVal = document.getElementById('active-schedule-time').value;
      if (!convId || !timeVal) return;
      if (lastOverview?.active?.task) {
        await postApi('/api/update-task', { conversationId: convId, scheduleTime: timeVal });
      } else {
        await postApi('/api/arm', { conversationId: convId, projectId: window.sidecar?.projectId || '', scheduleTime: timeVal });
      }
      void refresh();
    });

    document.getElementById('btn-schedule-15m').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      if (lastOverview?.active?.task) {
        await postApi('/api/snooze-task', { conversationId: convId, minutes: 15 });
      } else {
        await postApi('/api/arm', { conversationId: convId, projectId: window.sidecar?.projectId || '', delayMinutes: 15 });
      }
      void refresh();
    });

    document.getElementById('btn-schedule-1h').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      if (lastOverview?.active?.task) {
        await postApi('/api/snooze-task', { conversationId: convId, minutes: 60 });
      } else {
        await postApi('/api/arm', { conversationId: convId, projectId: window.sidecar?.projectId || '', delayMinutes: 60 });
      }
      void refresh();
    });

    document.getElementById('btn-schedule-clear').addEventListener('click', async () => {
      const convId = currentConversationId();
      if (!convId) return;
      await postApi('/api/update-task', { conversationId: convId, clearSchedule: true });
      void refresh();
    });

    // Bulk queue controls (Pause all / Resume all + Clear queue)
    document.getElementById('btn-pause-all').addEventListener('click', async e => {
      const mode = e.currentTarget.dataset.mode || 'pause';
      await postApi(mode === 'unpause' ? '/api/unpause-all' : '/api/pause-all', {});
      void refresh();
    });

    document.getElementById('btn-clear-queue').addEventListener('click', async () => {
      if (!clearQueueArmed) {
        clearQueueArmed = true;
        document.getElementById('btn-clear-queue').textContent = t('clearQueueConfirm');
        clearTimeout(clearQueueConfirmTimer);
        clearQueueConfirmTimer = setTimeout(resetClearQueueConfirm, 3000);
        return;
      }
      resetClearQueueConfirm();
      await postApi('/api/clear-queue', {});
      void refresh();
    });

    // Queue Task Editor controls + Live Prompt Preview bindings
    document.getElementById('btn-edit-close').addEventListener('click', () => closeTaskEditor(true));
    document.getElementById('btn-edit-cancel').addEventListener('click', () => closeTaskEditor(true));
    document.getElementById('edit-task-prompt').addEventListener('input', () => updateEditPromptPreview());
    document.getElementById('edit-task-group').addEventListener('change', () => updateEditPromptPreview());
    document.getElementById('edit-task-maxCycles').addEventListener('input', () => updateEditPromptPreview());
    document.getElementById('edit-task-maxCycles').addEventListener('change', () => updateEditPromptPreview());
    for (const btn of document.querySelectorAll('#edit-loop-picker .seg-opt')) {
      btn.addEventListener('click', () => {
        editLoopMode = btn.dataset.eloop;
        syncEditLoopButtons();
      });
    }
    document.getElementById('edit-task-schedule-time').addEventListener('input', () => {
      editScheduleDirty = true;
      editClearSchedule = false;
    });
    document.getElementById('btn-edit-clear-schedule').addEventListener('click', () => {
      document.getElementById('edit-task-schedule-time').value = '';
      editScheduleDirty = false;
      editClearSchedule = true;
    });
    for (const btn of document.querySelectorAll('[data-insert-edit]')) {
      btn.addEventListener('click', () => {
        const area = document.getElementById('edit-task-prompt');
        const token = btn.dataset.insertEdit || '';
        area.value = (area.value ? area.value.trimEnd() + ' ' : '') + token;
        area.focus();
        updateEditPromptPreview();
      });
    }
    document.getElementById('btn-edit-save').addEventListener('click', async () => {
      if (!editingTaskId) return;
      const promptVal = document.getElementById('edit-task-prompt').value.trim();
      const groupVal = document.getElementById('edit-task-group').value;
      const maxCycVal = Number(document.getElementById('edit-task-maxCycles').value);
      const schedVal = document.getElementById('edit-task-schedule-time').value;
      await postApi('/api/update-task', {
        conversationId: editingTaskId,
        ...(promptVal ? { resumePrompt: promptVal } : {}),
        ...(groupVal ? { quotaGroup: groupVal } : {}),
        loopMode: editLoopMode,
        maxCycles: maxCycVal,
        ...(editClearSchedule ? { clearSchedule: true } : editScheduleDirty && schedVal ? { scheduleTime: schedVal } : {}),
      });
      closeTaskEditor();
      void refresh();
    });

    // Recent Conversations discovery controls (filter, refresh, queue all quota-limited, queue selected)
    for (const btn of document.querySelectorAll('#conv-filter-picker .seg-opt')) {
      btn.addEventListener('click', () => {
        convFilter = btn.dataset.cfilter || 'all';
        for (const b of document.querySelectorAll('#conv-filter-picker .seg-opt')) b.classList.toggle('active', b === btn);
        renderRecentConversations();
      });
    }

    document.getElementById('btn-refresh-convs').addEventListener('click', async () => {
      const btn = document.getElementById('btn-refresh-convs');
      btn.classList.add('spinning');
      try {
        await refreshConversations();
      } finally {
        setTimeout(() => btn.classList.remove('spinning'), 350);
      }
    });

    document.getElementById('btn-arm-all-limited').addEventListener('click', async () => {
      const btn = document.getElementById('btn-arm-all-limited');
      btn.disabled = true;
      try {
        const res = await postApi('/api/arm-all-limited', {});
        const count = Number(res?.armedCount || 0);
        const failed = Number(res?.failedCount || 0);
        if (res?.ok === false || (failed > 0 && count === 0)) {
          flashConvFeedback(t('testFail'), true);
        } else {
          flashConvFeedback('✓ ' + t('bulkArmedFeedback') + ': ' + count);
        }
        await Promise.all([refresh(), refreshConversations()]);
      } catch {
        flashConvFeedback(t('testFail'), true);
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('btn-arm-selected').addEventListener('click', async () => {
      if (selectedConvIds.size === 0) return;
      const btn = document.getElementById('btn-arm-selected');
      btn.disabled = true;
      try {
        const ids = [...selectedConvIds];
        const res = await postApi('/api/arm-batch', { conversationIds: ids });
        if (res?.ok === false) {
          flashConvFeedback(t('testFail'), true);
          return;
        }
        selectedConvIds.clear();
        const count = Number(res?.armedCount || 0);
        const failed = Number(res?.failedCount || 0);
        if (failed > 0 && count === 0) {
          flashConvFeedback(t('testFail'), true);
        } else {
          flashConvFeedback('✓ ' + t('bulkArmedFeedback') + ': ' + count);
        }
        await Promise.all([refresh(), refreshConversations()]);
      } catch {
        flashConvFeedback(t('testFail'), true);
      } finally {
        btn.disabled = false;
      }
    });

    // Clear history
    document.getElementById('btn-clear-history').addEventListener('click', async () => {
      await postApi('/api/clear-history', {});
      void refresh();
    });

    // Settings switches
    for (const k of [
      'autoArmByDefault',
      'showInlineCheckbox',
      'showSidebarButton',
      'verifyQuotaBeforeResume',
      'notifyOnResume',
      'queueWaitForIdle',
      'quietHoursEnabled',
      'gitGuardEnabled',
      'keepAwakeOn5h',
      'keepAwakeAcOnly',
      'lowQuotaWarningEnabled',
      'gracefulCheckpointEnabled',
      'webhookEnabled',
    ]) {
      document.getElementById('set-' + k).addEventListener('change', async e => {
        await postApi('/api/settings', { [k]: e.target.checked });
        void refresh();
      });
    }

    // Auto-arm scope, queue mode, default loop pickers
    for (const btn of document.querySelectorAll('#auto-arm-scope-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { autoArmScope: btn.dataset.armscope });
        void refresh();
      });
    }
    for (const btn of document.querySelectorAll('#queue-mode-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { queueMode: btn.dataset.qmode });
        void refresh();
      });
    }
    for (const btn of document.querySelectorAll('#default-loop-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { defaultLoopMode: btn.dataset.dloop });
        void refresh();
      });
    }

    // Numeric & time settings inputs
    document.getElementById('set-queueStaggerSec').addEventListener('change', async e => {
      await postApi('/api/settings', { queueStaggerSec: Number(e.target.value) });
      void refresh();
    });
    document.getElementById('set-defaultMaxCycles').addEventListener('change', async e => {
      await postApi('/api/settings', { defaultMaxCycles: Number(e.target.value) });
      void refresh();
    });
    document.getElementById('set-quietHoursStart').addEventListener('change', async e => {
      await postApi('/api/settings', { quietHoursStart: e.target.value });
      void refresh();
    });
    document.getElementById('set-quietHoursEnd').addEventListener('change', async e => {
      await postApi('/api/settings', { quietHoursEnd: e.target.value });
      void refresh();
    });
    document.getElementById('set-lowQuotaWarningPct').addEventListener('change', async e => {
      await postApi('/api/settings', { lowQuotaWarningPct: Number(e.target.value) });
      void refresh();
    });
    document.getElementById('set-gracefulCheckpointPct').addEventListener('change', async e => {
      await postApi('/api/settings', { gracefulCheckpointPct: Number(e.target.value) });
      void refresh();
    });
    document.getElementById('set-gracefulCheckpointEtaMin').addEventListener('change', async e => {
      await postApi('/api/settings', { gracefulCheckpointEtaMin: Number(e.target.value) });
      void refresh();
    });

    // Webhook controls, per-event filters & Test notification
    document.getElementById('set-webhookType').addEventListener('change', async e => {
      syncTelegramRowVisibility();
      await postApi('/api/settings', { webhookType: e.target.value });
      void refresh();
    });
    document.getElementById('set-webhookUrl').addEventListener('input', () => {
      webhookDirty = true;
      syncTelegramRowVisibility();
    });
    document.getElementById('set-webhookTelegramChatId').addEventListener('input', () => {
      webhookDirty = true;
    });
    for (const cb of document.querySelectorAll('#webhook-events-grid [data-whevent]')) {
      cb.addEventListener('change', async e => {
        const key = cb.dataset.whevent;
        await postApi('/api/settings', { webhookEvents: { [key]: e.target.checked } });
        void refresh();
      });
    }
    async function saveWebhookSettings(showSavedBanner = true) {
      const urlVal = document.getElementById('set-webhookUrl').value.trim();
      const el = document.getElementById('webhook-saved');
      if (urlVal && !/^https?:\/\/\S+/i.test(urlVal)) {
        el.className = 'save-feedback err';
        el.textContent = t('webhookInvalidUrl');
        el.hidden = false;
        clearTimeout(webhookToastTimer);
        webhookToastTimer = setTimeout(() => { el.hidden = true; }, 2600);
        return false;
      }
      webhookDirty = false;
      await postApi('/api/settings', {
        webhookType: document.getElementById('set-webhookType').value,
        webhookUrl: urlVal,
        webhookTelegramChatId: document.getElementById('set-webhookTelegramChatId').value.trim(),
      });
      if (showSavedBanner) {
        el.className = 'save-feedback';
        el.textContent = t('saved');
        el.hidden = false;
        clearTimeout(webhookToastTimer);
        webhookToastTimer = setTimeout(() => { el.hidden = true; }, 1800);
      }
      void refresh();
      return true;
    }

    document.getElementById('btn-save-webhook').addEventListener('click', async () => {
      await saveWebhookSettings(true);
    });

    document.getElementById('btn-test-notify').addEventListener('click', async () => {
      const status = document.getElementById('test-notify-status');
      status.className = 'save-feedback';
      status.textContent = '…';
      status.hidden = false;
      try {
        if (webhookDirty) {
          const savedOk = await saveWebhookSettings(false);
          if (!savedOk) {
            status.className = 'save-feedback err';
            status.textContent = t('webhookInvalidUrl');
            return;
          }
        }
        const res = await postApi('/api/test-notification', {});
        if (res?.webhook && !res.webhook.ok) {
          status.className = 'save-feedback err';
          status.textContent = t('testFail') + ': ' + (res.webhook.error || res.webhook.status);
        } else if (res?.ok) {
          status.className = 'save-feedback';
          status.textContent = t('testOk') + (res.webhook?.ok ? ' (+ ' + res.webhook.provider + ')' : '');
        } else {
          status.className = 'save-feedback err';
          status.textContent = t('testFail');
        }
      } catch {
        status.className = 'save-feedback err';
        status.textContent = t('testFail');
      }
    });

    // Buffer presets & numeric input
    for (const btn of document.querySelectorAll('#buffer-presets .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { resetBufferSec: Number(btn.dataset.buffer) });
        void refresh();
      });
    }
    document.getElementById('set-resetBufferSec').addEventListener('change', async e => {
      await postApi('/api/settings', { resetBufferSec: Number(e.target.value) });
      void refresh();
    });

    // Language segmented picker
    for (const btn of document.querySelectorAll('#lang-picker .seg-opt')) {
      btn.addEventListener('click', async () => {
        await postApi('/api/settings', { language: btn.dataset.lang });
        void refresh();
      });
    }

    // Prompt presets, variable chips, custom preset creation & save
    function flashSaved() {
      const el = document.getElementById('prompt-saved');
      el.hidden = false;
      clearTimeout(saveToastTimer);
      saveToastTimer = setTimeout(() => { el.hidden = true; }, 1800);
    }
    document.getElementById('set-resumePrompt').addEventListener('input', () => {
      promptDirty = true;
    });
    for (const btn of document.querySelectorAll('[data-insert-default]')) {
      btn.addEventListener('click', () => {
        promptDirty = true;
        const area = document.getElementById('set-resumePrompt');
        const token = btn.dataset.insertDefault || '';
        area.value = (area.value ? area.value.trimEnd() + ' ' : '') + token;
        area.focus();
      });
    }
    document.getElementById('btn-save-prompt').addEventListener('click', async () => {
      const val = document.getElementById('set-resumePrompt').value.trim();
      if (!val) return;
      promptDirty = false;
      await postApi('/api/settings', { resumePrompt: val });
      flashSaved();
      void refresh();
    });
    document.getElementById('btn-add-preset').addEventListener('click', async () => {
      const labelInput = document.getElementById('custom-preset-label');
      const promptArea = document.getElementById('set-resumePrompt');
      const label = labelInput.value.trim();
      const prompt = promptArea.value.trim();
      if (!label || !prompt) return;
      const existing = Array.isArray(lastOverview?.settings?.customPromptPresets)
        ? lastOverview.settings.customPromptPresets
        : [];
      const id = 'usr_' + Date.now().toString(36);
      const next = [...existing, { id, label, prompt }];
      labelInput.value = '';
      await postApi('/api/settings', { customPromptPresets: next });
      flashSaved();
      void refresh();
    });

    // Initial load + lightweight 1s local countdown ticker + 4s backend sync (conversations every ~12s)
    void refresh();
    void refreshConversations();
    setInterval(tickLocalCountdowns, LOCAL_TICK_MS);
    setInterval(() => {
      if (!document.hidden) {
        void refresh();
        convSyncCounter++;
        if (convSyncCounter % 3 === 0) void refreshConversations();
      }
    }, BACKEND_SYNC_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        void refresh();
        void refreshConversations();
      }
    });
