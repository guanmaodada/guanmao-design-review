(() => {
  'use strict';

  function create({project, pages = []} = {}) {
    if (!project) throw new Error('PagePrd.create requires a stable project ID.');
    const delivery = JSON.parse(document.getElementById('dn-data')?.textContent || 'null');
    const readOnly = delivery?.kind === 'read';
    const storageKey = 'design-page-prd:' + project + ':1'
      + (delivery?.kind === 'editable' ? ':handoff:' + delivery.id : '');
    const defaults = new Map(pages.map(({id, prd, prdRevision}) => [id, {
      text: prd ?? '',
      revision: String(prdRevision ?? ''),
    }]));

    function readDrafts() {
      const edits = JSON.parse(localStorage.getItem(storageKey) || '{}');
      if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw new Error('Invalid PRD drafts');
      return edits;
    }

    function readContent(pageId, drafts = {}) {
      const current = defaults.get(pageId) || {text: '', revision: ''};
      const saved = Object.hasOwn(drafts, pageId) ? drafts[pageId] : null;
      const record = saved ?? (Object.hasOwn(delivery?.pagePrd || {}, pageId) ? delivery.pagePrd[pageId] : null);
      if (typeof record?.text !== 'string') return current.text;
      if (readOnly) return record.text;
      // An explicit replacement starts a new revision. An appended source keeps the saved edits.
      if ((record.revision ?? '') !== current.revision) return current.text;
      if (record.base === current.text) return record.text;
      if (typeof record.base === 'string' && current.text.startsWith(record.base)) {
        return [record.text, current.text.slice(record.base.length).trim()].filter(Boolean).join('\n\n');
      }
      return current.text;
    }

    function read() {
      if (readOnly) return {};
      try { return readDrafts(); }
      catch { return {}; }
    }

    let activeDialog;
    window.addEventListener('keydown', event => {
      if (activeDialog && event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        activeDialog.close();
      }
    }, true);

    function show(panel, pageId, editing, trigger) {
      if (activeDialog) return;
      const original = readContent(pageId, read());
      const dialog = document.createElement('dialog');
      dialog.className = 'page-prd-dialog';
      dialog.setAttribute('aria-label', '页面 PRD 整体说明');
      dialog.innerHTML = `
        <h2>页面 PRD 整体说明</h2>
        ${editing ? '<textarea aria-label="说明内容"></textarea><p class="page-prd-error" role="alert"></p>'
          : '<div class="page-prd-full" tabindex="0" aria-label="说明全文"></div>'}
        <div class="page-prd-actions">
          <button type="button" data-page-prd-close>${editing ? '取消' : '关闭'}</button>
          ${editing ? '<button type="button" class="page-prd-primary" data-page-prd-save>保存</button>' : ''}
        </div>`;

      const field = dialog.querySelector(editing ? 'textarea' : '.page-prd-full');
      if (editing) {
        field.value = original;
        const alert = dialog.querySelector('[role="alert"]');
        field.addEventListener('input', () => { alert.textContent = ''; });
        dialog.querySelector('[data-page-prd-save]').addEventListener('click', () => {
          try {
            const drafts = readDrafts();
            if (readContent(pageId, drafts) !== original) {
              alert.textContent = '此页说明已在其他标签页更新。输入仍在编辑框，可复制后重新打开核对。';
              return;
            }
            const base = defaults.get(pageId);
            const next = {...drafts, [pageId]: {base: base.text, revision: base.revision, text: field.value}};
            localStorage.setItem(storageKey, JSON.stringify(next));
          } catch {
            alert.textContent = '保存失败，已保留你输入的内容。';
            return;
          }
          update(panel, field.value);
          panel.querySelector('[role="status"]').textContent = '已保存到当前浏览器。';
          dialog.close();
        });
      } else {
        field.textContent = original || '本页暂无说明。';
      }
      dialog.querySelector('[data-page-prd-close]').addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (activeDialog !== dialog) return;
        activeDialog = undefined;
        if (trigger.isConnected) trigger.focus({preventScroll: true});
      });
      activeDialog = dialog;
      document.body.append(dialog);
      dialog.showModal();
      field.focus();
    }

    function update(panel, text) {
      const preview = panel.querySelector('.page-prd-preview');
      preview.textContent = text;
      const full = panel.querySelector('[data-page-prd-view]');
      full.disabled = !text.trim();
    }

    return {
      mount(host, pageId) {
        // The content and toolbar sit above the prototype canvas so pins keep the same coordinates.
        activeDialog?.close();
        activeDialog = undefined;
        if (!defaults.has(pageId)) defaults.set(pageId, {text: '', revision: ''});
        const panel = document.createElement('section');
        panel.className = 'page-prd';
        panel.setAttribute('aria-label', '页面 PRD 整体说明');
        panel.innerHTML = `
          <header class="page-prd-header">
            <h2>页面 PRD 整体说明</h2>
            <div class="page-prd-actions">
              <span role="status"></span>
              ${readOnly ? '' : '<button type="button" data-page-prd-edit>编辑</button>'}
              <button type="button" data-page-prd-view>查看全部</button>
            </div>
          </header>
          <div class="page-prd-preview" tabindex="0" aria-label="说明内容"></div>`;
        update(panel, readContent(pageId, read()));
        for (const button of panel.querySelectorAll('button')) {
          button.addEventListener('click', () => show(panel, pageId, button.hasAttribute('data-page-prd-edit'), button));
        }
        host.replaceChildren(panel);
      },
      snapshot() {
        const drafts = read();
        const entries = [];
        for (const [pageId, base] of defaults) {
          const text = readContent(pageId, drafts);
          if (text !== '' || base.text !== '') {
            entries.push([pageId, {text, base: base.text, revision: base.revision}]);
          }
        }
        return Object.fromEntries(entries);
      },
    };
  }

  window.PagePrd = {create};
})();
