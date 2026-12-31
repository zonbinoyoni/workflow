const board = document.querySelector("#board");
const parentLayer = document.querySelector("#parent-layer");
const subblockLayer = document.querySelector("#subblock-layer");
const connections = document.querySelector("#connections");
const drawer = document.querySelector("#drawer");
const backdrop = document.querySelector("#drawer-backdrop");
const titleInput = document.querySelector("#block-title");
const descriptionInput = document.querySelector("#block-description");
const blockUrlInput = document.querySelector("#block-url");
const subblockList = document.querySelector("#subblock-list");

const dataset = new URLSearchParams(window.location.search).get("dataset") === "second" ? "second" : "primary";
const supabaseConfig = globalThis.SUPABASE_CONFIG || {};
const documentUrl = supabaseConfig.url
  ? `${supabaseConfig.url}/rest/v1/editor_documents?section_key=eq.${dataset}&select=data`
  : "";

let blocks = [];
let activeBlockId = null;
let pointerDrag = null;
let pointerResize = null;
let justDraggedBlockId = null;
let saveTimer;
let visualLinks = [];
let visualLinkDrag = null;
let visualConnections;

function createVisualConnectionsLayer() {
  if (dataset !== "second") return;

  visualConnections = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  visualConnections.setAttribute("class", "visual-connections");
  visualConnections.setAttribute("aria-hidden", "true");
  board.append(visualConnections);
}

createVisualConnectionsLayer();

function makeId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createBlock() {
  return {
    id: makeId(),
    title: "Новый блок",
    description: "",
    url: "",
    x: 100,
    y: 24 + blocks.length * 76,
    width: 180,
    height: 56,
    fontScale: 1,
    subblocks: [],
  };
}

function createSubblock() {
  return { id: makeId(), title: "", comment: "", url: "" };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function clickableUrl(value) {
  const rawUrl = value.trim();
  if (!rawUrl) return "";
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  try {
    const url = new URL(candidate);
    return ["http:", "https:", "file:", "mailto:", "tel:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function renderBoard() {
  parentLayer.innerHTML = blocks.map((block) => `
    <article class="block-card" data-block-id="${escapeHtml(block.id)}" style="left:${block.x}px;top:${block.y}px;width:${block.width}px;height:${block.height}px;--title-size:${13 * block.fontScale}px;--description-size:${11 * block.fontScale}px;--link-size:${10 * block.fontScale}px" tabindex="0" aria-label="Блок ${escapeHtml(block.title || "Без названия")}">
      <span class="block-title">${escapeHtml(block.title.trim() || "Без названия")}</span>
      ${block.description ? `<span class="block-description">${escapeHtml(block.description)}</span>` : ""}
      ${clickableUrl(block.url || "") ? `<a class="block-link" href="${escapeHtml(clickableUrl(block.url))}" target="_blank" rel="noopener noreferrer">↗ Открыть ссылку</a>` : ""}
      <button class="remove-block" type="button" aria-label="Удалить блок ${escapeHtml(block.title || "Без названия")}" title="Удалить блок">×</button>
      <button class="resize-handle" type="button" aria-label="Изменить размер блока" title="Изменить размер блока"><span></span></button>
      ${dataset === "second" ? '<button class="direction-handle" type="button" aria-label="Потянуть связь к другой карточке" title="Потянуть связь к другой карточке"><span></span></button>' : ""}
    </article>
  `).join("");

  let contentGrew = false;
  board.querySelectorAll(".block-card").forEach((card) => {
    const block = blocks.find((item) => item.id === card.dataset.blockId);
    card.querySelector(".remove-block").addEventListener("click", (event) => {
      event.stopPropagation();
      deleteBlock(card.dataset.blockId);
    });
    card.querySelector(".block-link")?.addEventListener("click", (event) => event.stopPropagation());
    const directionHandle = card.querySelector(".direction-handle");
    if (directionHandle) {
      directionHandle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        visualLinkDrag = {
          sourceId: card.dataset.blockId,
          pointerId: event.pointerId,
          endX: card.offsetLeft + card.offsetWidth / 2,
          endY: card.offsetTop + card.offsetHeight,
        };
        directionHandle.setPointerCapture(event.pointerId);
      });
      directionHandle.addEventListener("pointermove", (event) => {
        if (!visualLinkDrag || event.pointerId !== visualLinkDrag.pointerId) return;
        const boardRect = board.getBoundingClientRect();
        visualLinkDrag.endX = event.clientX - boardRect.left;
        visualLinkDrag.endY = event.clientY - boardRect.top;
        renderVisualLinks();
      });
      const finishDirectionLink = (event) => {
        if (!visualLinkDrag || event.pointerId !== visualLinkDrag.pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        const targetCard = document.elementFromPoint(event.clientX, event.clientY)?.closest(".block-card");
        if (targetCard && targetCard.dataset.blockId !== visualLinkDrag.sourceId) {
          const sourceId = visualLinkDrag.sourceId;
          const targetId = targetCard.dataset.blockId;
          visualLinks = visualLinks.filter((link) => !(link.sourceId === sourceId && link.targetId === targetId));
          visualLinks.push({ sourceId, targetId });
        }
        visualLinkDrag = null;
        renderVisualLinks();
        scheduleSave();
      };
      directionHandle.addEventListener("pointerup", finishDirectionLink);
      directionHandle.addEventListener("pointercancel", (event) => {
        if (!visualLinkDrag || event.pointerId !== visualLinkDrag.pointerId) return;
        visualLinkDrag = null;
        renderVisualLinks();
      });
      directionHandle.addEventListener("click", (event) => event.stopPropagation());
    }
    const resizeHandle = card.querySelector(".resize-handle");
    resizeHandle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const block = blocks.find((item) => item.id === card.dataset.blockId);
      if (!block) return;
      pointerResize = {
        block,
        card,
        handle: resizeHandle,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originWidth: card.offsetWidth,
        originHeight: card.offsetHeight,
      };
      resizeHandle.setPointerCapture(event.pointerId);
    });
    resizeHandle.addEventListener("pointermove", (event) => {
      if (!pointerResize || event.pointerId !== pointerResize.pointerId) return;
      const nextWidth = Math.max(140, Math.round(pointerResize.originWidth + event.clientX - pointerResize.startX));
      const nextHeight = Math.max(56, Math.round(pointerResize.originHeight + event.clientY - pointerResize.startY));
      pointerResize.block.width = nextWidth;
      pointerResize.block.height = nextHeight;
      pointerResize.block.fontScale = textScaleForSize(nextWidth, nextHeight);
      pointerResize.card.style.width = `${nextWidth}px`;
      pointerResize.card.style.height = `${nextHeight}px`;
      applyTextScale(pointerResize.card, pointerResize.block);
      fitCardContent(pointerResize.card, pointerResize.block);
      renderSubblocksOnBoard();
      updateBoardExtent();
      renderVisualLinks();
    });
    const finishResize = (event) => {
      if (!pointerResize || event.pointerId !== pointerResize.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      pointerResize = null;
      scheduleSave();
    };
    resizeHandle.addEventListener("pointerup", finishResize);
    resizeHandle.addEventListener("pointercancel", finishResize);
    resizeHandle.addEventListener("click", (event) => event.stopPropagation());
    resizeHandle.addEventListener("keydown", (event) => {
      const steps = { ArrowRight: [10, 0], ArrowDown: [0, 10], ArrowLeft: [-10, 0], ArrowUp: [0, -10] };
      const step = steps[event.key];
      if (!step) return;
      event.preventDefault();
      const block = blocks.find((item) => item.id === card.dataset.blockId);
      if (!block) return;
      block.width = Math.max(140, block.width + step[0]);
      block.height = Math.max(56, block.height + step[1]);
      block.fontScale = textScaleForSize(block.width, block.height);
      card.style.width = `${block.width}px`;
      card.style.height = `${block.height}px`;
      applyTextScale(card, block);
      fitCardContent(card, block);
      renderSubblocksOnBoard();
      updateBoardExtent();
      renderVisualLinks();
      scheduleSave();
    });
    card.addEventListener("click", () => {
      if (justDraggedBlockId === card.dataset.blockId) {
        justDraggedBlockId = null;
        return;
      }
      openDrawer(card.dataset.blockId);
    });
    card.addEventListener("keydown", (event) => {
      if (event.target !== card) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openDrawer(card.dataset.blockId);
      }
    });
    card.addEventListener("pointerdown", (event) => {
      if (event.target.closest(".remove-block, .resize-handle")) return;
      if (event.button !== 0) return;
      const block = blocks.find((item) => item.id === card.dataset.blockId);
      if (!block) return;
      pointerDrag = {
        block,
        card,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: block.x,
        originY: block.y,
        moved: false,
      };
      card.setPointerCapture(event.pointerId);
    });
    card.addEventListener("pointermove", (event) => {
      if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
      const deltaX = event.clientX - pointerDrag.startX;
      const deltaY = event.clientY - pointerDrag.startY;
      if (!pointerDrag.moved && Math.hypot(deltaX, deltaY) < 4) return;
      pointerDrag.moved = true;
      event.preventDefault();
      pointerDrag.block.x = Math.max(0, Math.round(pointerDrag.originX + deltaX));
      pointerDrag.block.y = Math.max(0, Math.round(pointerDrag.originY + deltaY));
      pointerDrag.card.style.left = `${pointerDrag.block.x}px`;
      pointerDrag.card.style.top = `${pointerDrag.block.y}px`;
      renderSubblocksOnBoard();
      updateBoardExtent();
      renderVisualLinks();
    });
    const finishDrag = (event) => {
      if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
      const { moved, block, card: draggedCard } = pointerDrag;
      pointerDrag = null;
      draggedCard.style.cursor = "grab";
      if (!moved) return;
      event.preventDefault();
      justDraggedBlockId = block.id;
      scheduleSave();
      window.setTimeout(() => {
        if (justDraggedBlockId === block.id) justDraggedBlockId = null;
      }, 0);
    };
    card.addEventListener("pointerup", finishDrag);
    card.addEventListener("pointercancel", finishDrag);
    card.addEventListener("gotpointercapture", () => {
      card.style.cursor = "grabbing";
    });
    if (fitCardContent(card, block)) contentGrew = true;
  });
  if (contentGrew) scheduleSave();
  renderSubblocksOnBoard();
  updateBoardExtent();
  renderVisualLinks();
}

function visualPath(startX, startY, endX, endY) {
  const deltaY = Math.abs(endY - startY);
  const curve = Math.max(24, deltaY * 0.35);
  const direction = endY >= startY ? 1 : -1;
  return `M ${startX} ${startY} C ${startX} ${startY + curve * direction}, ${endX} ${endY - curve * direction}, ${endX} ${endY}`;
}

function renderVisualLinks() {
  if (!visualConnections) return;

  const paths = visualLinks.map((link) => {
    const source = board.querySelector(`.block-card[data-block-id="${CSS.escape(link.sourceId)}"]`);
    const target = board.querySelector(`.block-card[data-block-id="${CSS.escape(link.targetId)}"]`);
    if (!source || !target) return "";

    const startX = source.offsetLeft + source.offsetWidth / 2;
    const startY = source.offsetTop + source.offsetHeight;
    const endX = target.offsetLeft + target.offsetWidth / 2;
    const endY = target.offsetTop;
    return `<path class="visual-direction" d="${visualPath(startX, startY, endX, endY)}"/>`;
  }).join("");

  let preview = "";
  if (visualLinkDrag) {
    const source = board.querySelector(`.block-card[data-block-id="${CSS.escape(visualLinkDrag.sourceId)}"]`);
    if (source) {
      const startX = source.offsetLeft + source.offsetWidth / 2;
      const startY = source.offsetTop + source.offsetHeight;
      preview = `<path class="visual-direction visual-direction-preview" d="${visualPath(startX, startY, visualLinkDrag.endX, visualLinkDrag.endY)}"/>`;
    }
  }

  visualConnections.innerHTML = `
    <defs>
      <marker id="direction-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth">
        <path d="M 0 0 L 8 4 L 0 8 z"></path>
      </marker>
    </defs>
    ${paths}
    ${preview}
  `;
}

function subblockLayout(block) {
  const childWidth = Math.max(100, Math.min(132, Math.round(block.width * 0.72)));
  const childHeight = 48;
  const gapX = 14;
  const gapY = 22;
  const columns = Math.min(3, block.subblocks.length);
  const rowWidth = columns * childWidth + Math.max(0, columns - 1) * gapX;
  const startX = Math.max(0, block.x + (block.width - rowWidth) / 2);
  const startY = block.y + block.height + 38;

  return block.subblocks.map((item, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    return {
      block,
      item,
      x: startX + column * (childWidth + gapX),
      y: startY + row * (childHeight + gapY),
      width: childWidth,
      height: childHeight,
      parentX: block.x + block.width / 2,
      parentY: block.y + block.height,
    };
  });
}

function renderSubblocksOnBoard() {
  const layout = blocks.flatMap(subblockLayout);
  subblockLayer.innerHTML = layout.map(({ block, item, x, y, width, height }) => `
    <div class="subblock-node" style="left:${x}px;top:${y}px;width:${width}px;height:${height}px">
      <button class="subblock-node-open" type="button" data-parent-id="${escapeHtml(block.id)}" data-subblock-id="${escapeHtml(item.id)}" aria-label="Открыть подблок ${escapeHtml(item.title || "Без названия")}">
        <span class="subblock-node-title">${escapeHtml(item.title.trim() || "Без названия")}</span>
        ${item.comment ? `<span class="subblock-node-comment">${escapeHtml(item.comment)}</span>` : ""}
      </button>
      ${clickableUrl(item.url || "") ? `<a class="subblock-node-link" href="${escapeHtml(clickableUrl(item.url))}" target="_blank" rel="noopener noreferrer" aria-label="Открыть ссылку подблока" title="${escapeHtml(item.url)}">↗</a>` : ""}
    </div>
  `).join("");

  connections.innerHTML = layout.map(({ parentX, parentY, x, y, width }) => {
    const childX = x + width / 2;
    const curve = Math.max(18, (y - parentY) / 2);
    return `<path class="connection" d="M ${parentX} ${parentY} C ${parentX} ${parentY + curve}, ${childX} ${y - curve}, ${childX} ${y}"/>`;
  }).join("");

  subblockLayer.querySelectorAll(".subblock-node-open").forEach((node) => {
    node.addEventListener("click", () => openDrawer(node.dataset.parentId, node.dataset.subblockId));
  });
  subblockLayer.querySelectorAll(".subblock-node-link").forEach((link) => {
    link.addEventListener("click", (event) => event.stopPropagation());
  });
}

function updateBoardExtent() {
  const nodes = [...board.querySelectorAll(".block-card, .subblock-node")];
  const width = Math.max(window.innerWidth - 48, nodes.reduce((max, node) => Math.max(max, node.offsetLeft + node.offsetWidth), 0));
  const height = Math.max(window.innerHeight - 48, nodes.reduce((max, node) => Math.max(max, node.offsetTop + node.offsetHeight), 0));
  board.style.minWidth = `${width}px`;
  board.style.minHeight = `${height}px`;
  connections.setAttribute("width", `${width}px`);
  connections.setAttribute("height", `${height}px`);
  connections.setAttribute("viewBox", `0 0 ${width} ${height}`);
  if (visualConnections) {
    visualConnections.setAttribute("width", `${width}px`);
    visualConnections.setAttribute("height", `${height}px`);
    visualConnections.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
}

function fitCardContent(card, block) {
  const contentHeight = requiredCardHeight(card);
  if (contentHeight > card.offsetHeight) {
    block.height = contentHeight;
    card.style.height = `${contentHeight}px`;
    return true;
  }
  return false;
}

function textScaleForSize(width, height) {
  return Math.min(4, Math.max(0.6, Math.sqrt((width / 180) * (height / 56))));
}

function applyTextScale(card, block) {
  card.style.setProperty("--title-size", `${13 * block.fontScale}px`);
  card.style.setProperty("--description-size", `${11 * block.fontScale}px`);
}

function requiredCardHeight(card) {
  const title = card.querySelector(".block-title");
  const description = card.querySelector(".block-description");
  const link = card.querySelector(".block-link");
  const styles = getComputedStyle(card);
  const padding = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom);
  const content = [title, description, link].filter(Boolean);
  const gaps = Math.max(0, content.length - 1) * parseFloat(styles.rowGap);
  return Math.ceil(content.reduce((height, element) => height + element.offsetHeight, 0) + gaps + padding + 2);
}

function openDrawer(blockId, selectedSubblockId) {
  activeBlockId = blockId;
  const block = blocks.find((item) => item.id === blockId);
  if (!block) return;
  titleInput.value = block.title;
  descriptionInput.value = block.description || "";
  blockUrlInput.value = block.url || "";
  renderSubblocks(block);
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  backdrop.classList.add("open");
  window.setTimeout(() => {
    if (!selectedSubblockId) {
      titleInput.focus();
      return;
    }
    const subblockCard = [...subblockList.querySelectorAll(".subblock-card")]
      .find((card) => card.dataset.subblockId === selectedSubblockId);
    const subblockTitle = subblockCard?.querySelector("[data-field='title']");
    if (subblockTitle) {
      subblockTitle.focus();
      subblockTitle.scrollIntoView({ block: "nearest" });
    }
  }, 120);
}

function closeDrawer() {
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  backdrop.classList.remove("open");
  activeBlockId = null;
}

function renderSubblocks(block) {
  subblockList.innerHTML = block.subblocks.map((item, index) => `
    <section class="subblock-card" data-subblock-id="${escapeHtml(item.id)}">
      <div class="subblock-card-top">
        <button class="remove-subblock" type="button" aria-label="Удалить подблок" title="Удалить подблок">×</button>
      </div>
      <input class="subblock-field" data-field="title" type="text" maxlength="100" placeholder="Название" value="${escapeHtml(item.title)}">
      <textarea class="subblock-field subblock-comment" data-field="comment" rows="2" maxlength="500" placeholder="Комментарий или заметка">${escapeHtml(item.comment)}</textarea>
      <div class="url-field-wrap">
        <span class="url-icon" aria-hidden="true">↗</span>
        <input class="subblock-field subblock-url" data-field="url" type="url" maxlength="2000" placeholder="https://ссылка-на-ресурс.ru" value="${escapeHtml(item.url)}">
      </div>
    </section>
  `).join("");

  subblockList.querySelectorAll(".subblock-card").forEach((card) => {
    const item = block.subblocks.find((subblock) => subblock.id === card.dataset.subblockId);
    card.querySelectorAll("[data-field]").forEach((field) => {
      field.addEventListener("input", () => {
        item[field.dataset.field] = field.value;
        renderSubblocksOnBoard();
        scheduleSave();
      });
    });
    card.querySelector(".remove-subblock").addEventListener("click", () => {
      block.subblocks = block.subblocks.filter((subblock) => subblock.id !== item.id);
      renderSubblocks(block);
      renderBoard();
      scheduleSave();
    });
  });
}

function scheduleSave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 350);
}

async function save() {
  try {
    if (!documentUrl || !supabaseConfig.publishableKey) throw new Error("Supabase не настроен.");
    const response = await fetch(`${supabaseConfig.url}/rest/v1/editor_documents`, {
      method: "POST",
      headers: {
        apikey: supabaseConfig.publishableKey,
        Authorization: `Bearer ${supabaseConfig.publishableKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify([{
        section_key: dataset,
        data: dataset === "second" ? { blocks, visualLinks } : { blocks },
      }]),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || "Не удалось сохранить данные.");
    }
  } catch (error) {
    console.error("Не удалось сохранить данные:", error);
  }
}

async function load() {
  try {
    if (!documentUrl || !supabaseConfig.publishableKey) throw new Error("Supabase не настроен.");
    const response = await fetch(documentUrl, {
      headers: {
        apikey: supabaseConfig.publishableKey,
        Authorization: `Bearer ${supabaseConfig.publishableKey}`,
      },
    });
    if (!response.ok) throw new Error("Не удалось загрузить данные.");
    const rows = await response.json();
    const document = rows[0]?.data;
    if (!document || !Array.isArray(document.blocks)) throw new Error("Файл данных имеет неверный формат.");
    visualLinks = dataset === "second" && Array.isArray(document.visualLinks)
      ? document.visualLinks.filter((link) =>
          link &&
          typeof link.sourceId === "string" &&
          typeof link.targetId === "string" &&
          link.sourceId !== link.targetId
        )
      : [];
    let needsMigration = false;
    blocks = document.blocks.map((block, index) => {
      const width = Number.isFinite(block.width) && block.width >= 140 ? block.width : 180;
      const height = Number.isFinite(block.height) && block.height >= 56 ? block.height : 56;
      const url = typeof block.url === "string" ? block.url : "";
      const fontScale = Number.isFinite(block.fontScale) && block.fontScale >= 0.6 && block.fontScale <= 4
        ? block.fontScale
        : textScaleForSize(width, height);
      if (width !== block.width || height !== block.height || url !== block.url || fontScale !== block.fontScale) needsMigration = true;
      if (Number.isFinite(block.x) && Number.isFinite(block.y)) {
        return { ...block, x: Math.max(0, block.x), y: Math.max(0, block.y), width, height, fontScale, url };
      }
      needsMigration = true;
      return {
        ...block,
        x: 100 + (index % 4) * 200,
        y: 24 + Math.floor(index / 4) * 80,
        width,
        height,
        fontScale,
        url,
      };
    });
    renderBoard();
    if (needsMigration) scheduleSave();
  } catch (error) {
    console.error("Не удалось загрузить данные:", error);
    parentLayer.innerHTML = `<p class="load-error">${escapeHtml(error.message || "Ошибка загрузки")}</p>`;
  }
}

function addBlock() {
  const block = createBlock();
  blocks.push(block);
  renderBoard();
  openDrawer(block.id);
  scheduleSave();
}

function deleteBlock(blockId) {
  if (!blocks.some((block) => block.id === blockId)) return;
  blocks = blocks.filter((block) => block.id !== blockId);
  if (dataset === "second") {
    visualLinks = visualLinks.filter(
      (link) => link.sourceId !== blockId && link.targetId !== blockId,
    );
  }
  if (activeBlockId === blockId) closeDrawer();
  renderBoard();
  scheduleSave();
}

document.querySelector("#add-block").addEventListener("click", addBlock);
document.querySelector("#close-drawer").addEventListener("click", closeDrawer);
backdrop.addEventListener("click", closeDrawer);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && drawer.classList.contains("open")) closeDrawer();
});

titleInput.addEventListener("input", () => {
  const block = blocks.find((item) => item.id === activeBlockId);
  if (!block) return;
  block.title = titleInput.value;
  renderBoard();
  scheduleSave();
});

blockUrlInput.addEventListener("input", () => {
  const block = blocks.find((item) => item.id === activeBlockId);
  if (!block) return;
  block.url = blockUrlInput.value;
  renderBoard();
  scheduleSave();
});

descriptionInput.addEventListener("input", () => {
  const block = blocks.find((item) => item.id === activeBlockId);
  if (!block) return;
  block.description = descriptionInput.value;
  renderBoard();
  scheduleSave();
});

document.querySelector("#add-subblock").addEventListener("click", () => {
  const block = blocks.find((item) => item.id === activeBlockId);
  if (!block) return;
  block.subblocks.push(createSubblock());
  renderSubblocks(block);
  renderBoard();
  const newCard = subblockList.lastElementChild;
  newCard.querySelector("[data-field='title']").focus();
  scheduleSave();
});

document.querySelector("#delete-block").addEventListener("click", () => {
  if (!activeBlockId) return;
  deleteBlock(activeBlockId);
});

load();
