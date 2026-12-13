(() => {
  'use strict';

  const anchorAttributes = ['data-dn-anchor','id','data-action','name'];
  const semanticTarget = 'button,a,input,select,textarea,[role="button"],label,th,td,h1,h2,h3,p,img';
  const anchorLabel = element => (element.getAttribute('aria-label') || element.getAttribute('alt') || element.textContent || '')
    .replace(/\s+/g,' ').trim();

  function create({project, fileName = project, legacyStorageKey, migratePage, resolveLegacyAnchor, getPagePrd, scopeTitles = new Map()} = {}) {
    if (!project) throw new Error('DevNotes.create requires a stable project ID.');

    const dataElement = document.getElementById('dn-data');
    if (!dataElement) throw new Error('DevNotes requires the dn-data JSON script.');
    const exportData = JSON.parse(dataElement.textContent);
    const readOnly = exportData?.kind==='read';
    const handoff = exportData?.kind==='editable' ? exportData : null;
    const exportSource = readOnly ? '' : '<!doctype html>\n' + document.documentElement.outerHTML;
    const baseStorageKey = 'design-dev-notes:'+project+':1';
    const storageKey = handoff ? baseStorageKey+':handoff:'+handoff.id : baseStorageKey;
    const notesState = {notes:exportData?.notes ?? [], nextId:exportData?.nextId ?? 1};
    const images = window.ReviewImages?.store(storageKey);
    const uploads = new Set();
    let lastStored;
    let warning = '';
    if (!readOnly) {
      try {
        lastStored = localStorage.getItem(storageKey);
        const older = !handoff && legacyStorageKey && lastStored === null
          ? localStorage.getItem(legacyStorageKey) : null;
        const raw = lastStored ?? older;
        if (raw !== null) {
          const saved = JSON.parse(raw);
          if (!Array.isArray(saved?.notes) || !Number.isSafeInteger(saved.nextId)) throw new Error('Invalid notes');
          Object.assign(notesState, saved);
        }
      } catch {
        lastStored = undefined;
        warning = '无法读取浏览器草稿。本次编辑暂留在此页，可导出备份。';
      }
    }
    const clamp = value => Math.max(0,Math.min(1,value));
    let migrated = false;
    notesState.notes = notesState.notes.map(({id,page,pageTitle,target,anchor,label,title,text,point,images,imageSeq})=>{
      const scope = migratePage?.(page) || page;
      migrated ||= scope !== page;
      return {
        id,page:scope,pageTitle,target,anchor,text:String(text ?? ''),title:String(title ?? label ?? ''),
        images:Array.isArray(images) ? images.filter(image=>window.ReviewImages?.valid(image)) : [], imageSeq: imageSeq || 0,
        point:Number.isFinite(point?.x) && Number.isFinite(point?.y) ? {x:clamp(point.x),y:clamp(point.y)} : undefined,
      };
    });
    if (migrated && !readOnly) persist();
    const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const filled = note => Boolean(note.title.trim() || note.text.trim() || note.images?.length);
    const currentNotes = () => notesState.notes.filter(note=>note.page===scene?.page && (!readOnly || filled(note)));
    const number = note => String(currentNotes().indexOf(note)+1).padStart(2,'0');
    const byId = id => currentNotes().find(note=>note.id===id);
    function defaultTitle(note) {
      const firstLine = Array.from(note.text.trim().split('\n',1)[0].trim());
      return firstLine.length>24 ? firstLine.slice(0,24).join('')+'…' : firstLine.join('') || (note.images?.length ? '图片说明' : '空白草稿');
    }
    const titleOf = note => note.title.trim() || defaultTitle(note);
    const markerLabel = note => number(note)+' '+titleOf(note);

    const drawer = document.createElement('aside');
    drawer.id = 'dn-drawer';
    drawer.setAttribute('aria-labelledby','dn-heading');
    drawer.hidden = true;
    const layer = document.createElement('div');
    layer.className = 'dn-point-layer';
    let stage, scene, toggle, listButton, placementHint, controls, activeId;
    let enabled = true;
    let panelOpen = null;
    let allOpen = false;
    let picking = false;
    let pinDrag, suppressPinClick;
    let drawerPosition, drawerDrag;
    let selectedNoteIds = null;
    let draggedNoteId;

    function moveDrawer(x, y) {
      const viewport = document.documentElement;
      drawerPosition = {
        x:Math.max(0,Math.min(x,viewport.clientWidth - drawer.offsetWidth)),
        y:Math.max(0,Math.min(y,viewport.clientHeight - drawer.offsetHeight)),
      };
      drawer.style.left = drawerPosition.x+'px';
      drawer.style.top = drawerPosition.y+'px';
      drawer.classList.add('dn-moved');
    }

    function keepDrawerInView() {
      if (drawerPosition && !drawer.hidden) moveDrawer(drawerPosition.x,drawerPosition.y);
    }

    function resizeDrawer(bounds, edge, dx, dy) {
      const viewport = document.documentElement;
      const fromLeft = edge==='left';
      const maxWidth = fromLeft ? bounds.right : viewport.clientWidth - bounds.left;
      const maxHeight = viewport.clientHeight - bounds.top;
      const width = Math.min(maxWidth,Math.max(300,bounds.width+(fromLeft ? -dx : dx)));
      const height = Math.min(maxHeight,Math.max(260,bounds.height+dy));
      drawer.style.setProperty('--dn-custom-width',width+'px');
      drawer.style.setProperty('--dn-custom-height',height+'px');
      drawer.classList.add('dn-resized');
      moveDrawer(fromLeft ? bounds.right-drawer.offsetWidth : bounds.left,bounds.top);
    }

    drawer.addEventListener('pointerdown',event=>{
      if (!event.isPrimary || event.button!==0 || event.target.closest('button')) return;
      const edge = event.target.closest('[data-dn-resize]')?.dataset.dnResize;
      if (!edge && !event.target.closest('.dn-head')) return;
      const bounds = drawer.getBoundingClientRect();
      drawerDrag = {id:event.pointerId,bounds,edge,x:event.clientX,y:event.clientY};
      drawer.setPointerCapture(event.pointerId);
      if (!edge) drawer.classList.add('dn-dragging');
      event.preventDefault();
    });
    drawer.addEventListener('pointermove',event=>{
      if (event.pointerId!==drawerDrag?.id) return;
      const {bounds,edge,x,y} = drawerDrag;
      const dx = event.clientX-x;
      const dy = event.clientY-y;
      if (edge) resizeDrawer(bounds,edge,dx,dy);
      else moveDrawer(bounds.left+dx,bounds.top+dy);
    });
    drawer.addEventListener('lostpointercapture',()=>{
      drawerDrag = undefined;
      drawer.classList.remove('dn-dragging');
    });
    window.addEventListener('resize',keepDrawerInView);
    new ResizeObserver(keepDrawerInView).observe(drawer);

    function persist() {
      if (lastStored === undefined) return false;
      try {
        if (localStorage.getItem(storageKey) !== lastStored) {
          warning = '另一页面已更新这份草稿。此处改动暂留在当前页，可导出备份。';
          return false;
        }
        const value = JSON.stringify(notesState);
        localStorage.setItem(storageKey,value);
        lastStored = value;
        warning = '';
        return true;
      } catch {
        warning = '本地保存失败。此处改动暂留在当前页，请先导出备份。';
        return false;
      }
    }

    function updateToggle() {
      if (!toggle) return;
      toggle.textContent = enabled ? (picking ? '取消落点' : '隐藏研发说明') : '显示研发说明 ('+currentNotes().filter(filled).length+')';
      toggle.setAttribute('aria-pressed',String(enabled));
      toggle.toggleAttribute('data-picking',picking);
      listButton.hidden = !enabled || (drawerWanted() && !allOpen) || picking;
      placementHint.hidden = !picking;
      stage.classList.toggle('dn-point-picking',picking);
    }

    const drawerWanted = () => panelOpen ?? currentNotes().some(filled);

    function stageGeometry() {
      const box = stage.getBoundingClientRect();
      return {
        left:box.left+stage.clientLeft,
        top:box.top+stage.clientTop,
        width:stage.scrollWidth,
        height:stage.scrollHeight,
      };
    }

    function pointAt(x,y) {
      const box = stageGeometry();
      return {
        x:clamp((x-box.left+stage.scrollLeft)/box.width),
        y:clamp((y-box.top+stage.scrollTop)/box.height),
      };
    }

    const fallbackPoint = index => ({x:.07+.045*(index%5),y:.09+.035*(Math.floor(index/5)%12)});

    function findAnchor(anchor) {
      let candidates;
      if (anchorAttributes.includes(anchor?.attribute) && typeof anchor.value==='string') {
        candidates = stage.querySelectorAll('['+anchor.attribute+'="'+CSS.escape(anchor.value)+'"]');
      } else if (/^[a-z][a-z0-9-]*$/.test(anchor?.tag || '') && typeof anchor.label==='string' && anchor.label) {
        candidates = Array.from(stage.querySelectorAll(anchor.tag)).filter(element=>anchorLabel(element)===anchor.label);
      } else return null;
      const visible = Array.from(candidates).filter(element=>element.getClientRects().length && getComputedStyle(element).visibility==='visible');
      return visible.length===1 ? visible[0] : null;
    }

    function locatePoint(x,y) {
      const wasPicking = stage.classList.contains('dn-point-picking');
      if (wasPicking) stage.classList.remove('dn-point-picking');
      const target = document.elementsFromPoint(x,y).find(element=>element!==stage && stage.contains(element));
      if (wasPicking) stage.classList.add('dn-point-picking');
      return {point:pointAt(x,y),anchor:target && makeAnchor(target,x,y)};
    }

    function makeAnchor(target,x,y) {
      function at(element,key) {
        if (findAnchor(key)!==element) return;
        const box = element.getBoundingClientRect();
        if (box.width && box.height) return {...key,x:clamp((x-box.left)/box.width),y:clamp((y-box.top)/box.height)};
      }
      for (let element=target; element && element!==stage; element=element.parentElement) {
        for (const attribute of anchorAttributes) {
          const value = element.getAttribute(attribute);
          const anchor = value && at(element,{attribute,value});
          if (anchor) return anchor;
        }
        if (element.matches(semanticTarget)) {
          const label = anchorLabel(element);
          const anchor = label && at(element,{tag:element.localName,label});
          if (anchor) return anchor;
        }
      }
    }

    function anchorPosition(anchor) {
      const element = findAnchor(anchor);
      if (!element || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return null;
      watchAnchor(element);
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const x = rect.left+clamp(anchor.x)*rect.width;
      const y = rect.top+clamp(anchor.y)*rect.height;
      for (let parent=element.parentElement; parent && parent!==stage; parent=parent.parentElement) {
        const style = getComputedStyle(parent);
        const box = parent.getBoundingClientRect();
        const left = box.left+parent.clientLeft;
        const top = box.top+parent.clientTop;
        if ((style.overflowX!=='visible' && (x<left || x>left+parent.clientWidth))
          || (style.overflowY!=='visible' && (y<top || y>top+parent.clientHeight))) return null;
      }
      const origin = stageGeometry();
      return {x:x-origin.left,y:y-origin.top};
    }

    function migrateLegacyPins() {
      const legacy = currentNotes().filter(note=>note.target || !note.point);
      if (!legacy.length) return;
      let changed = false;
      for (const [index,note] of legacy.entries()) {
        const anchor = note.target && resolveLegacyAnchor?.(note.target, stage, scene.page);
        if (anchor?.getClientRects().length) {
          const box = anchor.getBoundingClientRect();
          const x = box.right-Math.min(12,box.width/2);
          const y = box.top+Math.min(12,box.height/2);
          note.point = pointAt(x,y);
          if (stage.contains(anchor)) note.anchor = makeAnchor(anchor,x,y);
          delete note.target;
          changed = true;
        } else if (note.target==='page:overview' || !note.point) {
          note.point = fallbackPoint(index);
          // A control missing from the current scene can still resolve when another scene opens.
          if (note.target==='page:overview') delete note.target;
          changed = true;
        }
      }
      if (changed && !readOnly && !persist() && !drawer.hidden) showSaveResult(false);
    }

    function pinPosition(point) {
      const {width,height} = stageGeometry();
      return {
        x:Math.max(16,Math.min(width-16,point.x*width))-stage.scrollLeft,
        y:Math.max(12,Math.min(height-12,point.y*height))-stage.scrollTop,
      };
    }

    function placePin(pin,point) {
      const {x,y} = pinPosition(point);
      pin.style.left = x+'px';
      pin.style.top = y+'px';
    }

    function placeNote(pin,note) {
      const position = note.anchor ? anchorPosition(note.anchor) : pinPosition(note.point);
      pin.hidden = !position || position.x<0 || position.x>stage.clientWidth
        || position.y<0 || position.y>stage.clientHeight;
      if (position) {
        pin.style.left = position.x+'px';
        pin.style.top = position.y+'px';
      }
    }

    function drawMarkers() {
      layer.replaceChildren();
      if (!scene || !enabled || picking) return;
      for (const element of observedAnchors) {
        if (stage.contains(element)) continue;
        anchorObserver.unobserve(element);
        observedAnchors.delete(element);
      }
      const stageBox = stageGeometry();
      const parent = layer.parentElement;
      const host = parent.getBoundingClientRect();
      const left = stageBox.left - host.left - parent.clientLeft + parent.scrollLeft;
      const top = stageBox.top - host.top - parent.clientTop + parent.scrollTop;
      layer.style.cssText = `left:${left}px;top:${top}px;width:${stage.clientWidth}px;height:${stage.clientHeight}px`;
      for (const note of currentNotes()) {
        if (!note.point && !note.anchor) continue;
        const pin = document.createElement('span');
        pin.className = 'dn-point-pin';
        placeNote(pin,note);
        pin.innerHTML = `<button type="button" class="dn-mark${readOnly?'':' dn-movable'}" data-dn-command="open"
          data-dn-value="${note.id}" aria-label="${esc(markerLabel(note))}" title="${esc(titleOf(note))}">${number(note)}</button>`;
        layer.append(pin);
      }
    }

    let markerFrame;
    function scheduleMarkers() {
      if (!enabled || !scene || markerFrame || pinDrag) return;
      markerFrame = requestAnimationFrame(()=>{
        markerFrame = undefined;
        if (enabled && scene && !pinDrag) drawMarkers();
      });
    }
    const stageObserver = new ResizeObserver(scheduleMarkers);
    const contentObserver = new MutationObserver(scheduleMarkers);
    const anchorObserver = new ResizeObserver(scheduleMarkers);
    const observedAnchors = new Set();
    function watchAnchor(element) {
      if (!observedAnchors.has(element)) {
        anchorObserver.observe(element);
        observedAnchors.add(element);
      }
    }
    window.addEventListener('scroll',scheduleMarkers,true);
    window.addEventListener('resize',scheduleMarkers);
    document.addEventListener('toggle',event=>{
      if (!stage?.contains(event.target)) return;
      migrateLegacyPins();
      scheduleMarkers();
    },true);

    function drawNoteList(items) {
      const canSort = !readOnly && !selectedNoteIds && items.length>1;
      const intro = selectedNoteIds ? '勾选要删除的说明，可全选当前列表。'
        : readOnly ? '点页面上的编号，或从下方选择一条说明。'
        : '点击画布上的编号查看说明，拖动编号可移动位置。'+(canSort ? '按住列表整行可拖动排序。' : '');
      const rows = items.map(item=>{
        const title = esc(titleOf(item));
        const body = item.text.trim();
        const preview = body && body!==titleOf(item) ? `<small class="dn-list-preview">${esc(body)}</small>` : '';
        const label = `<span class="dn-number">${number(item)}</span><span><strong>${title}</strong>${preview}${item.images?.length ? `<span class="image-note-count">${item.images.length} 张图</span>` : ''}</span>`;
        if (selectedNoteIds) return `<li><label class="dn-note-option"><input type="checkbox" data-dn-note-id="${item.id}">${label}</label></li>`;
        return `<li class="dn-note-row" data-dn-order-id="${item.id}"${canSort?' draggable="true"':''}>
          <button type="button" data-dn-command="open" data-dn-value="${item.id}"${canSort?' aria-keyshortcuts="ArrowUp ArrowDown"':''}>
            ${label}${canSort?'<span class="dn-sort-grip" aria-hidden="true"></span>':''}
          </button>
        </li>`;
      }).join('');
      return `
        <p class="dn-intro">${intro}</p>
        ${readOnly ? '' : selectedNoteIds ? `
          <div class="dn-list-actions">
            <label class="dn-select-all"><input type="checkbox" id="dn-select-all">全选当前列表</label>
            <button type="button" class="dn-button dn-danger" data-dn-command="bulk-remove" disabled>删除所选 (0)</button>
            <button type="button" class="dn-button" data-dn-command="bulk-cancel">取消多选</button>
          </div>` : `
          <div class="dn-list-actions">
            <button type="button" class="dn-button dn-primary" data-dn-command="start">＋ 新增说明</button>
            ${items.length?'<button type="button" class="dn-button" data-dn-command="bulk-start">批量删除</button>':''}
          </div>`}
        <p class="dn-list-feedback" role="status"></p>
        <ul class="dn-list">${rows}</ul>
        ${items.length?'':'<p class="dn-meta">本页还没有说明。</p>'}
      `;
    }

    function updateSelectionControls() {
      const checkboxes = drawer.querySelectorAll('[data-dn-note-id]');
      for (const checkbox of checkboxes) checkbox.checked = selectedNoteIds.has(Number(checkbox.dataset.dnNoteId));
      const count = selectedNoteIds.size;
      const all = drawer.querySelector('#dn-select-all');
      all.checked = count>0 && count===checkboxes.length;
      all.indeterminate = count>0 && !all.checked;
      const remove = drawer.querySelector('[data-dn-command="bulk-remove"]');
      remove.disabled = count===0;
      remove.textContent = '删除所选 ('+count+')';
    }

    function drawAllNotes() {
      const groups = new Map();
      for (const note of notesState.notes) {
        if (readOnly && !filled(note)) continue;
        if (!groups.has(note.page)) groups.set(note.page,[]);
        groups.get(note.page).push(note);
      }
      const sections = Array.from(groups,([page,items])=>`
        <section class="dn-all-group">
          <h3>${esc(scopeTitles.get(page) || items[0].pageTitle || page)}</h3>
          ${items.map((note,index)=>`
            <details class="dn-all-note" data-dn-all-id="${esc(note.id)}">
              <summary><span class="dn-number">${String(index+1).padStart(2,'0')}</span> <strong>${esc(titleOf(note))}</strong></summary>
              ${note.text ? `<p class="dn-copy">${esc(note.text)}</p>` : ''}
              ${note.images.length ? '<div data-dn-all-images></div>' : ''}
            </details>`).join('')}
        </section>`).join('');
      return `<button type="button" class="dn-button" data-dn-command="show">查看当前状态说明</button>
        ${sections || '<p class="dn-meta">还没有研发说明。</p>'}`;
    }

    function drawDrawer(focus = false) {
      drawer.hidden = !scene || picking || (!allOpen && (!enabled || !drawerWanted()));
      if (drawer.hidden) return;
      const note = allOpen ? undefined : byId(activeId);
      const items = currentNotes();
      const content = allOpen ? drawAllNotes() : note ? `
        <div class="dn-list-actions">
          <button type="button" class="dn-button" data-dn-command="list">‹ 返回说明列表</button>
          ${readOnly?'':'<button type="button" class="dn-button dn-danger" data-dn-command="remove">删除这条说明</button>'}
        </div>
        <h3><span>${number(note)}</span> <strong id="dn-note-title">${esc(titleOf(note))}</strong></h3>
        ${readOnly ? `<p class="dn-copy">${esc(note.text)}</p><div data-dn-images></div>` : `
          <label class="dn-title-field">标题 <small>留空时使用正文首行</small>
            <input id="dn-title" type="text" maxlength="60" value="${esc(note.title)}" placeholder="选填">
          </label>
          <label class="dn-field">给研发的说明
            <textarea id="dn-text" rows="12" maxlength="6000" placeholder="例如：字段如何取值，按钮何时可用，失败时如何处理。">${esc(note.text)}</textarea>
          </label>
          <div data-dn-images></div>
          <div class="dn-editor-actions">
            <button type="button" class="dn-button dn-primary" data-dn-command="save-continue">保存并继续添加</button>
            <p class="dn-save" aria-live="polite" role="status">${warning?'':filled(note)?'草稿保存在当前浏览器。':'输入后自动保存。'}</p>
          </div>`}
      ` : drawNoteList(items);
      drawer.innerHTML = `
        <header class="dn-head" title="拖动标题栏移动浮窗">
          <div class="dn-head-title">
            <svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor" aria-hidden="true">
              <circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/>
              <circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/>
              <circle cx="3" cy="15" r="1.5"/><circle cx="9" cy="15" r="1.5"/>
            </svg>
            <div><p>${allOpen?'所有页面与状态':esc(scene.title)} · ${readOnly?'只读查看版':handoff?'可编辑交接版':'低保真'}</p><h2 id="dn-heading" tabindex="-1">${allOpen?'全部研发说明':'研发说明'}</h2></div>
          </div>
          <button type="button" class="dn-close" data-dn-command="collapse" aria-label="收起说明抽屉" title="收起说明抽屉">×</button>
        </header>
        <div class="dn-body${note&&!readOnly?' dn-editor':''}">${content}
          <p id="dn-warning" role="alert" ${warning?'':'hidden'}>${esc(warning)}</p>
        </div>
        ${!readOnly ? `<footer class="dn-footer">
          <div class="dn-export-actions">
            <button type="button" class="dn-button" data-dn-command="export" data-dn-value="read">导出带说明的 HTML</button>
            <button type="button" class="dn-button" data-dn-command="export" data-dn-value="editable">导出可编辑 HTML</button>
          </div>
          <small aria-live="polite" id="dn-export-message">${getPagePrd?'页面 PRD 整体说明、研发标注和图片随两种 HTML 一起导出。':'图片随两种 HTML 一起导出。研发可打开只读版查看原图。'}</small>
        </footer>` : ''}
        <span class="dn-resize dn-resize-left" data-dn-resize="left" title="向左拖宽，向下拖高" aria-hidden="true"></span>
        <span class="dn-resize dn-resize-right" data-dn-resize="right" title="拖动调整宽度和高度" aria-hidden="true"></span>
      `;
      if (allOpen) {
        for (const details of drawer.querySelectorAll('[data-dn-all-id]')) {
          const attachmentHost = details.querySelector('[data-dn-all-images]');
          if (!attachmentHost) continue;
          const entry = notesState.notes.find(note=>String(note.id)===details.dataset.dnAllId);
          details.addEventListener('toggle',()=>{
            if (details.open && entry) window.ReviewImages?.mount(attachmentHost,{
              store:images,getImages:()=>entry.images,readOnly:true,
            });
          },{once:true});
        }
      }
      if (note) {
        const attachmentHost = drawer.querySelector('[data-dn-images]');
        function saveImages(fields) {
          if (!notesState.notes.includes(note) || readOnly) return;
          const previous = note.images;
          Object.assign(note, fields);
          const saved = persist();
          if (saved) discardImages(previous);
          if (note === byId(activeId) && !drawer.hidden) {
            const title = drawer.querySelector('#dn-note-title');
            if (title) title.textContent = titleOf(note);
            showSaveResult(saved);
            const currentHost = drawer.querySelector('[data-dn-images]');
            if (currentHost !== attachmentHost) ReviewImages.refresh(currentHost);
          }
          updateToggle();
          drawMarkers();
        }
        window.ReviewImages?.mount(attachmentHost, {
          store: images, uploads,
          getImages: () => note.images || [],
          addImages: incoming => saveImages(ReviewImages.append(note, incoming)),
          removeImage: id => saveImages({images: note.images.filter(image => image.id !== id)}),
          setCaption: (id, caption) => saveImages({images: note.images.map(image => image.id === id ? {...image, caption} : image)}),
          textField: drawer.querySelector('#dn-text'),
          readOnly,
        });
      }
      if (selectedNoteIds && !note && !allOpen) updateSelectionControls();
      keepDrawerInView();
      if (focus) (drawer.querySelector('#dn-text') || drawer.querySelector('#dn-heading')).focus({preventScroll:true});
    }

    function showSaveResult(saved) {
      const message = drawer.querySelector('.dn-save');
      if (message) message.textContent = saved ? '已自动保存到当前浏览器。' : '';
      const alert = drawer.querySelector('#dn-warning');
      alert.textContent = warning;
      alert.hidden = !warning;
    }

    function sync(focus = false) {
      updateToggle();
      drawMarkers();
      drawDrawer(focus);
    }

    function startPlacement() {
      allOpen = false;
      picking = true;
      sync();
      toggle.focus({preventScroll:true});
    }

    function discardImages(previous) {
      if (!previous.length || !images) return;
      const retained = new Set(notesState.notes.flatMap(note=>note.images.map(image=>image.id)));
      for (const image of previous) if (!retained.has(image.id)) images.remove(image.id).catch(()=>{});
    }

    function removeNotes(items, bulk = false) {
      if (readOnly || !items.length) return;
      const message = bulk ? '删除选中的 '+items.length+' 条研发说明？' : '删除这条研发说明？';
      if (!confirm(message)) return;
      const previous = notesState.notes;
      const ids = new Set(items.map(item=>item.id));
      notesState.notes = previous.filter(item=>!ids.has(item.id));
      if (!persist()) {
        notesState.notes = previous;
        warning = '删除未保存，所选说明已保留。请检查浏览器存储后重试。';
        showSaveResult(false);
        return;
      }
      discardImages(items.flatMap(note=>note.images));
      activeId = undefined;
      selectedNoteIds = null;
      sync(true);
      drawer.querySelector('.dn-list-feedback').textContent = '已删除 '+items.length+' 条说明。';
    }

    function addPoint(location) {
      const note = {id:notesState.nextId++,page:scene.page,pageTitle:scene.title,title:'',text:'',images:[],imageSeq:0,...location};
      notesState.notes.push(note);
      activeId = note.id;
      persist();
      picking = false;
      sync(true);
    }

    async function download(kind) {
      const editable = kind==='editable';
      await Promise.all(uploads);
      const notes = notesState.notes.filter(filled);
      const message = drawer.querySelector('#dn-export-message');
      const initialView = scene.view;
      const pagePrd = getPagePrd?.();
      if (!editable && !notes.length && !Object.keys(pagePrd || {}).length) {
        if (message) message.textContent = getPagePrd?'填写至少一条研发说明或页面 PRD 整体说明后即可导出。':'填写至少一条说明后即可导出。';
        return;
      }
      const pageIndexes = new Map();
      let exportedNotes;
      try {
        exportedNotes = await Promise.all((editable?notesState.notes:notes).map(async note=>{
          const index = pageIndexes.get(note.page) || 0;
          pageIndexes.set(note.page,index+1);
          const embedded = note.images?.length ? await ReviewImages.embed(note.images,images) : [];
          return {...note,images:embedded,point:note.point || fallbackPoint(index)};
        }));
      } catch (error) {
        if (message) message.textContent = '导出失败：'+error.message;
        return;
      }
      const payload = {
        kind:editable?'editable':'read',
        id:Array.from(crypto.getRandomValues(new Uint32Array(4)),value=>value.toString(16)).join('-'),
        view:initialView,
        notes:exportedNotes,
        ...(pagePrd && {pagePrd}),
        nextId:notesState.nextId,
      };
      const data = JSON.stringify(payload).replace(/</g,'\\u003c');
      const html = exportSource.replace(/(<script id="dn-data" type="application\/json">)[^<]*(<\/script>)/,(_,start,end)=>start+data+end);
      const url = URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = editable ? fileName+'-研发说明-可编辑.html' : fileName+'-研发说明.html';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      if (message) message.textContent = editable ? '已生成可编辑 HTML，可将文件交给同事继续编辑。' : '已生成只读查看版 HTML。';
    }

    function close() {
      enabled = false;
      panelOpen = false;
      allOpen = false;
      picking = false;
      activeId = undefined;
      selectedNoteIds = null;
      sync();
      toggle?.focus({preventScroll:true});
    }

    function collapse() {
      const wasAll = allOpen;
      allOpen = false;
      if (!wasAll) panelOpen = false;
      activeId = undefined;
      selectedNoteIds = null;
      sync();
      (wasAll ? controls?.querySelector('[data-dn-command="all"]') : listButton)?.focus({preventScroll:true});
    }

    document.addEventListener('click', event=>{
      const command = event.target.closest('[data-dn-command]');
      if (!command) {
        if (!picking || !stage?.contains(event.target)) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (event.detail>0) addPoint(locatePoint(event.clientX,event.clientY));
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (command===suppressPinClick && event.detail>0) {
        suppressPinClick = undefined;
        return;
      }
      const {dnCommand: name, dnValue: value} = command.dataset;
      if (name==='toggle') {
        if (picking) {picking = false; sync(true);}
        else if (enabled) close();
        else {enabled = true; allOpen = false; panelOpen = true; sync(true);}
      }
      if (name==='collapse') collapse();
      if (name==='show') {enabled = true; allOpen = false; panelOpen = true; sync(true);}
      if (name==='all') {
        allOpen = true;
        picking = false;
        activeId = undefined;
        selectedNoteIds = null;
        sync(true);
      }
      if (name==='start') startPlacement();
      if (name==='save-continue' && byId(activeId)) {
        if (persist()) startPlacement();
        else {
          showSaveResult(false);
          drawer.querySelector('#dn-warning').scrollIntoView({block:'nearest'});
        }
      }
      if (name==='open') {allOpen = false; panelOpen = true; activeId = Number(value); selectedNoteIds = null; sync(true);}
      if (name==='list') {activeId = undefined; sync(true);}
      if (name==='export') download(value);
      if (name==='remove') removeNotes(currentNotes().filter(note=>note.id===activeId));
      if (name==='bulk-start') {
        selectedNoteIds = new Set();
        drawDrawer();
        drawer.querySelector('#dn-select-all').focus({preventScroll:true});
      }
      if (name==='bulk-cancel') {
        selectedNoteIds = null;
        drawDrawer();
        drawer.querySelector('[data-dn-command="bulk-start"]').focus({preventScroll:true});
      }
      if (name==='bulk-remove' && selectedNoteIds) removeNotes(currentNotes().filter(note=>selectedNoteIds.has(note.id)),true);
    },true);

    drawer.addEventListener('change',event=>{
      if (!selectedNoteIds) return;
      const checkbox = event.target;
      if (checkbox.id==='dn-select-all') {
        selectedNoteIds = new Set(checkbox.checked ? currentNotes().map(note=>note.id) : []);
      } else if (checkbox.hasAttribute('data-dn-note-id')) {
        const id = Number(checkbox.dataset.dnNoteId);
        if (checkbox.checked) selectedNoteIds.add(id);
        else selectedNoteIds.delete(id);
      } else return;
      updateSelectionControls();
    });

    drawer.addEventListener('input',event=>{
      const note = byId(activeId);
      if (!note || readOnly) return;
      if (event.target.id==='dn-title') note.title = event.target.value;
      else if (event.target.id==='dn-text') note.text = event.target.value;
      else return;
      drawer.querySelector('#dn-note-title').textContent = titleOf(note);
      const button = layer.querySelector('.dn-mark[data-dn-value="'+note.id+'"]');
      button?.setAttribute('aria-label',markerLabel(note));
      if (button) button.title = titleOf(note);
      showSaveResult(persist());
    });

    document.addEventListener('pointerdown',event=>{
      if (readOnly || picking || !event.isPrimary || event.button!==0) return;
      suppressPinClick = undefined;
      const button = event.target.closest('.dn-mark.dn-movable');
      if (!button || !layer.contains(button)) return;
      const note = byId(Number(button.dataset.dnValue));
      if (!note) return;
      const pin = button.closest('.dn-point-pin');
      const box = pin.getBoundingClientRect();
      pinDrag = {
        id:event.pointerId, button, pin, note, x:event.clientX, y:event.clientY,
        centerX:box.left+box.width/2, centerY:box.top+box.height/2,
      };
      button.setPointerCapture(event.pointerId);
    });

    document.addEventListener('pointermove',event=>{
      if (pinDrag?.id!==event.pointerId || !pinDrag.pin.isConnected) return;
      const dx = event.clientX-pinDrag.x;
      const dy = event.clientY-pinDrag.y;
      if (!pinDrag.point && Math.hypot(dx,dy)<5) return;
      pinDrag.location = {x:pinDrag.centerX+dx,y:pinDrag.centerY+dy};
      pinDrag.point = pointAt(pinDrag.location.x,pinDrag.location.y);
      pinDrag.pin.classList.add('dn-pin-moving');
      placePin(pinDrag.pin,pinDrag.point);
    });

    function endPinDrag(event) {
      if (pinDrag?.id!==event.pointerId) return;
      const {button,pin,note,location} = pinDrag;
      pinDrag = undefined;
      pin.classList.remove('dn-pin-moving');
      if (!location || !pin.isConnected) return;
      if (event.type!=='pointerup') {
        placeNote(pin,note);
        return;
      }
      suppressPinClick = button;
      const previous = {point:note.point,anchor:note.anchor,target:note.target};
      Object.assign(note,locatePoint(location.x,location.y));
      delete note.target;
      if (persist()) {
        placeNote(pin,note);
        if (!drawer.hidden) showSaveResult(true);
        return;
      }
      Object.assign(note,previous);
      placeNote(pin,note);
      warning = '位置未保存，编号已恢复原位置。';
      if (drawer.hidden) {
        panelOpen = true;
        sync();
      } else showSaveResult(false);
    }
    document.addEventListener('pointerup',endPinDrag);
    document.addEventListener('pointercancel',endPinDrag);
    document.addEventListener('lostpointercapture',endPinDrag);

    function reorderNote(id, targetId, after) {
      const items = currentNotes();
      const from = items.findIndex(note=>note.id===id);
      const target = items.findIndex(note=>note.id===targetId);
      if (from<0 || target<0 || from===target) return;
      const position = target + Number(after) - Number(from<target);
      if (from===position) return;
      const [note] = items.splice(from,1);
      items.splice(position,0,note);
      const ids = new Set(items.map(item=>item.id));
      const previous = notesState.notes;
      let index = 0;
      notesState.notes = previous.map(item=>ids.has(item.id)?items[index++]:item);
      if (!persist()) {
        notesState.notes = previous;
        warning = '排序未保存，原顺序已保留。请检查浏览器存储后重试。';
        showSaveResult(false);
        return;
      }
      sync();
      drawer.querySelector('.dn-list-feedback').textContent = '已调整到第 '+(position+1)+' 条。';
      drawer.querySelector('[data-dn-order-id="'+id+'"] [data-dn-command="open"]')?.focus({preventScroll:true});
    }

    function clearDropTarget() {
      drawer.querySelector('.dn-drop-before,.dn-drop-after')?.classList.remove('dn-drop-before','dn-drop-after');
    }

    function endNoteDrag() {
      draggedNoteId = undefined;
      drawer.querySelector('.dn-sort-source')?.classList.remove('dn-sort-source');
      clearDropTarget();
    }

    function afterRow(event, row) {
      const {top,height} = row.getBoundingClientRect();
      return event.clientY>=top+height/2;
    }

    drawer.addEventListener('dragstart',event=>{
      const row = event.target.closest('.dn-note-row[draggable="true"]');
      if (!row) return;
      draggedNoteId = Number(row.dataset.dnOrderId);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain',String(draggedNoteId));
      row.classList.add('dn-sort-source');
    });
    drawer.addEventListener('dragover',event=>{
      if (draggedNoteId===undefined) return;
      const row = event.target.closest('[data-dn-order-id]');
      clearDropTarget();
      if (!row || Number(row.dataset.dnOrderId)===draggedNoteId) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      row.classList.add(afterRow(event,row)?'dn-drop-after':'dn-drop-before');
    });
    drawer.addEventListener('dragleave',event=>{
      if (!drawer.contains(event.relatedTarget)) clearDropTarget();
    });
    drawer.addEventListener('drop',event=>{
      const row = event.target.closest('[data-dn-order-id]');
      if (draggedNoteId===undefined || !row) return;
      event.preventDefault();
      const id = draggedNoteId;
      endNoteDrag();
      reorderNote(id,Number(row.dataset.dnOrderId),afterRow(event,row));
    });
    drawer.addEventListener('dragend',endNoteDrag);
    drawer.addEventListener('keydown',event=>{
      if (!event.target.matches('[data-dn-command="open"]') || !['ArrowUp','ArrowDown'].includes(event.key)) return;
      const row = event.target.closest('.dn-note-row[draggable="true"]');
      if (!row) return;
      event.preventDefault();
      const down = event.key==='ArrowDown';
      const target = down ? row.nextElementSibling : row.previousElementSibling;
      if (target) reorderNote(Number(row.dataset.dnOrderId),Number(target.dataset.dnOrderId),down);
    });

    document.addEventListener('submit',event=>{
      if (picking && stage?.contains(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },true);

    document.addEventListener('keydown',event=>{
      if (event.key==='Escape' && scene && (picking || drawer.contains(event.target))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (picking) {picking = false; sync(true);}
        else collapse();
        return;
      }
      if (picking && event.key!=='Tab' && stage?.contains(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },true);

    return {
      initialView:exportData?.view,
      mount({pageId, title, stage: currentStage, controls: currentControls, view} = {}) {
        const nextScene = currentStage && currentControls && pageId ? {page:pageId,title,view} : null;
        const changed = nextScene?.page!==scene?.page;
        const stageChanged = currentStage!==stage;
        if (stageChanged || changed) {
          stage?.classList.remove('dn-point-picking');
          pinDrag = undefined;
          suppressPinClick = undefined;
        }
        if (currentControls!==controls) controls?.querySelector('.dn-tools')?.remove();
        scene = nextScene;
        if (scene?.title) scopeTitles.set(scene.page,scene.title);
        stage = currentStage;
        controls = currentControls;
        if (changed) {
          picking = false;
          activeId = undefined;
          selectedNoteIds = null;
          endNoteDrag();
        }
        stageObserver.disconnect();
        contentObserver.disconnect();
        anchorObserver.disconnect();
        observedAnchors.clear();
        if (!scene) {
          drawer.hidden = true;
          layer.remove();
          toggle = undefined;
          return;
        }
        if (!drawer.isConnected) document.body.append(drawer);
        if (stageChanged || !layer.isConnected) {
          stage.parentElement.classList.add('dn-stage-host');
          stage.parentElement.append(layer);
        }
        stageObserver.observe(stage);
        if (stage.firstElementChild) stageObserver.observe(stage.firstElementChild);
        contentObserver.observe(stage,{subtree:true,childList:true,characterData:true,attributes:true});
        toggle = controls.querySelector('.dn-toggle');
        if (!toggle) {
          const actions = document.createElement('div');
          actions.className = 'dn-tools';
          actions.innerHTML = `
            <button type="button" class="dn-button dn-toggle" data-dn-command="toggle" aria-controls="dn-drawer"></button>
            <button type="button" class="dn-button dn-list-button" data-dn-command="show" hidden>当前状态说明</button>
            <button type="button" class="dn-button" data-dn-command="all" aria-controls="dn-drawer">查看全部研发说明</button>
            <p class="dn-placement-hint" role="status" hidden>点击原型画布上的任意位置，放置说明编号。</p>`;
          controls.append(actions);
        }
        toggle = controls.querySelector('.dn-toggle');
        listButton = controls.querySelector('.dn-list-button');
        placementHint = controls.querySelector('.dn-placement-hint');
        migrateLegacyPins();
        if (changed) sync();
        else {
          updateToggle();
          drawMarkers();
        }
      },
    };
  }

  window.DevNotes = {create};
})();
