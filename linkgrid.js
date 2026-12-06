/* ==========================================================================
   1. CONFIGURATION & DEFAULT LAYOUT
   ========================================================================== */

/**
 * Default grid arrangement.
 * - Each inner array is one row; each string is a cell key matching `#cell_<key>`
 *   in grid_experiment.html, or `""` for an empty cell.
 * - Top and bottom empty rows act as breathing room (padding) around the tiles.
 * - Edit this table directly to test new starting layouts.
 */
const DEFAULT_GRID = [
    ["",      "",      "dpfilm",    "",      "",    "dpblog",      "",      ""     ],
    ["vim",   "",      "",    "",      "",    "",      "",      ""     ],
    ["",      "name7", "",    "name8", "",    "name5", "",      "you"  ],
    ["name1", "",      "beh", "",      "",    "",      "name6", ""     ],
    ["",      "name2", "",    "",      "",    "",      "",      "name4"],
    ["",      "",      "",    "",      "",    "name3", "",      ""     ],
    ["",      "",      "",    "",      "blu", "",      "",      ""     ],
    ["",      "filmscnr", "",   "objkt", "",    "",      "",      "everyperson"],
];

const ROWS = DEFAULT_GRID.length;
const COLS = DEFAULT_GRID[0].length;

/**
 * Key used to save/restore the user's arrangement in browser localStorage.
 * Bump the version suffix (e.g. v2) if you change DEFAULT_GRID dimensions
 * or add/remove cells, so old saved layouts don't hide the new content.
 */
const STORAGE_KEY = "aulerius_grid_layout_v4";

/**
 * Rules for sequences of tiles that "activate" when placed next to each other.
 * Currently tracks the 8 letters of "aulerius" arranged left-to-right.
 */
const MATCH_RULES = [
    {
        name: "name_sequence",
        type: "free", // "continuous" (must start from chain[0]) or "free" (any matching adjacent pairs)
        chain: [
            { key: "name1" },
            { key: "name2", dir: "right" },
            { key: "name3", dir: "right" },
            { key: "name4", dir: "right" },
            { key: "name5", dir: "right" },
            { key: "name6", dir: "right" },
            { key: "name7", dir: "right" },
            { key: "name8", dir: "right" },
        ],
    },
];

// Snap animation when a row/column is released after dragging
const SNAP_TRANSITION = "transform 0.15s cubic-bezier(0.2, 0.8, 0.2, 1)";

// Minimum pixel movement before a click becomes a slide
const DRAG_THRESHOLD_PX = 5;

/* ==========================================================================
   2. RUNTIME STATE
   ========================================================================== */

// Flat list of all cells in the grid: { r, c, key, el }
let items = [];

// Temporary clone elements created while sliding a row/col so tiles wrap smoothly
let ghosts = [];

// Drag interaction state
let isDragging = false;
let dragOccurred = false; // Used to block link clicks after a slide
let startX = 0;
let startY = 0;
let dragAxis = null;      // "x" (row slide) or "y" (column slide)
let dragIndex = null;     // { row, col } where the pointer went down
let currentCellWidth = 0;
let currentCellHeight = 0;
let currentDragShift = 0; // How far we've dragged, measured in cell units (float)

const gridWindow = document.getElementById("grid-window");
const templatesContainer = document.getElementById("templates");

/* ==========================================================================
   3. INITIALIZATION & PERSISTENCE (localStorage)
   ========================================================================== */

function init() {
    // Tell CSS how many rows/cols we have so cells size themselves correctly
    document.documentElement.style.setProperty("--grid-rows", ROWS);
    document.documentElement.style.setProperty("--grid-cols", COLS);

    // Load saved layout from browser storage if valid, otherwise use DEFAULT_GRID
    const initialGrid = loadSavedGrid() || DEFAULT_GRID;
    buildGridFromMatrix(initialGrid);

    setupEvents();
}

/**
 * Reads the saved 2D array from localStorage.
 * Returns null if nothing is saved yet or if the dimensions don't match.
 */
function loadSavedGrid() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;

        const parsed = JSON.parse(raw);
        const validSize =
            Array.isArray(parsed) &&
            parsed.length === ROWS &&
            parsed.every((row) => Array.isArray(row) && row.length === COLS);

        return validSize ? parsed : null;
    } catch (err) {
        console.warn("Could not load saved grid layout:", err);
        return null;
    }
}

/**
 * Serializes the current `items` positions back into a 2D array and saves
 * it to localStorage so the arrangement persists across page reloads.
 */
function saveCurrentGrid() {
    const matrix = Array.from({ length: ROWS }, () => Array(COLS).fill(""));
    items.forEach((item) => {
        if (item.key) {
            matrix[item.r][item.c] = item.key;
        }
    });

    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(matrix));
    } catch (err) {
        console.warn("Could not save grid layout:", err);
    }
}

/* ==========================================================================
   4. GRID RENDERING & CONTROLS (Reset / Shuffle)
   ========================================================================== */

/**
 * Builds all DOM cells from a 2D array of keys (like DEFAULT_GRID).
 * We create a DOM `.item` for every (row, col) — even empty ones — so the
 * dotted grid lines are drawn across the whole window.
 */
function buildGridFromMatrix(matrix) {
    gridWindow.innerHTML = "";
    items = [];
    ghosts = [];

    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const key = (matrix[r] && matrix[r][c]) ? matrix[r][c].trim() : "";
            const el = document.createElement("div");
            el.className = "item";

            if (key) {
                el.id = key;
                el.dataset.key = key;
                el.innerHTML = getTemplateHtml(key);
            }

            gridWindow.appendChild(el);
            setCellTransform(el, r, c);
            updatePositionAttributes(el, r, c);

            items.push({ r, c, key: key || null, el });
        }
    }

    checkMatches();
}

/**
 * Looks up `#cell_<key>` inside the hidden `<div id="templates">` in HTML.
 */
function getTemplateHtml(key) {
    const template = templatesContainer.querySelector(`#cell_${key}`);
    if (!template) {
        console.warn(`Template for key '${key}' not found.`);
        return `<div class="item-content">?</div>`;
    }
    return template.innerHTML;
}

/**
 * Moves a cell element to grid coordinates (r, c).
 * Because each `.item` is 1 cell wide and 1 cell tall, translating by
 * (c * 100%, r * 100%) places it at column `c`, row `r`.
 */
function setCellTransform(el, r, c) {
    el.style.transform = `translate(${c * 100}%, ${r * 100}%)`;
}

function updatePositionAttributes(el, r, c) {
    el.dataset.row = r;
    el.dataset.col = c;
}

/**
 * Restores the hardcoded DEFAULT_GRID and clears the saved arrangement.
 */
function resetGrid() {
    localStorage.removeItem(STORAGE_KEY);
    buildGridFromMatrix(DEFAULT_GRID);
}

/**
 * Randomly redistributes all non-empty tiles across the grid and saves.
 * Uses the standard Fisher-Yates shuffle on a flat list of all cell keys.
 */
function shuffleGrid() {
    // Collect all current keys (including "" for empty cells) into a flat list
    const flatKeys = items.map((item) => item.key || "");

    // Fisher-Yates shuffle
    for (let i = flatKeys.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [flatKeys[i], flatKeys[j]] = [flatKeys[j], flatKeys[i]];
    }

    // Reshape back into a ROWS x COLS 2D matrix
    const matrix = [];
    for (let r = 0; r < ROWS; r++) {
        matrix.push(flatKeys.slice(r * COLS, (r + 1) * COLS));
    }

    buildGridFromMatrix(matrix);
    saveCurrentGrid();
}

/* ==========================================================================
   5. POINTER / DRAG INTERACTION
   ========================================================================== */

/**
 * Positive modulo helper: wraps `value` into the range [0, max).
 * Unlike JS's `%`, this handles negative numbers properly (toroidal wrap).
 */
function wrap(value, max) {
    return ((value % max) + max) % max;
}

function setupEvents() {
    gridWindow.addEventListener("mousedown", onPointerDown);
    window.addEventListener("mousemove", onPointerMove);
    window.addEventListener("mouseup", onPointerUp);

    // Prevent browser's native image/link dragging from hijacking our slide
    gridWindow.addEventListener("dragstart", (e) => e.preventDefault());

    // Capture-phase click handler: blocks link navigation if the pointer slid
    gridWindow.addEventListener("click", onClickCapture, true);

    // Touch support (maps single touch to the same handlers)
    gridWindow.addEventListener(
        "touchstart",
        (e) => onPointerDown(e.touches[0]),
        { passive: false },
    );
    window.addEventListener(
        "touchmove",
        (e) => {
            if (isDragging && e.cancelable) e.preventDefault();
            onPointerMove(e.touches[0]);
        },
        { passive: false },
    );
    window.addEventListener("touchend", onPointerUp);
}

function onClickCapture(e) {
    if (dragOccurred) {
        e.preventDefault();
        e.stopImmediatePropagation();
    }
}

function onPointerDown(e) {
    const rect = gridWindow.getBoundingClientRect();
    dragOccurred = false;

    currentCellWidth = rect.width / COLS;
    currentCellHeight = rect.height / ROWS;

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;

    dragIndex = {
        row: Math.floor(y / currentCellHeight),
        col: Math.floor(x / currentCellWidth),
    };
    dragAxis = null;
    currentDragShift = 0;
}

function onPointerMove(e) {
    if (!isDragging || !e) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    // Lock onto the X or Y axis once the pointer moves past the threshold
    if (!dragAxis) {
        if (Math.abs(dx) > DRAG_THRESHOLD_PX || Math.abs(dy) > DRAG_THRESHOLD_PX) {
            dragAxis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
            dragOccurred = true;
            createGhostsForActiveLine();
        } else {
            return;
        }
    }

    currentDragShift =
        dragAxis === "x" ? dx / currentCellWidth : dy / currentCellHeight;

    updateDragVisuals();
}

/**
 * Returns true if `item` belongs to the row (for X drag) or column (for Y drag)
 * currently being slid.
 */
function isItemInActiveLine(item) {
    if (dragAxis === "x") return item.r === dragIndex.row;
    if (dragAxis === "y") return item.c === dragIndex.col;
    return false;
}

/**
 * Why "ghosts" exist:
 * When a tile slides off the right edge, it wraps around to enter from the left.
 * At the exact boundary, the tile needs to be visible on BOTH edges at once.
 * So for every cell in the active row/col, we spawn two temporary clones offset
 * by -totalSize and +totalSize cells. They move in lockstep and are deleted
 * once the snap animation finishes.
 */
function createGhostsForActiveLine() {
    ghosts.forEach((g) => g.el.remove());
    ghosts = [];

    const totalSize = dragAxis === "x" ? COLS : ROWS;
    const activeItems = items.filter(isItemInActiveLine);

    activeItems.forEach((item) => {
        [-totalSize, totalSize].forEach((shiftUnit) => {
            const clone = item.el.cloneNode(true);
            clone.removeAttribute("id"); // Avoid duplicate DOM IDs; data-key stays
            clone.classList.add("ghost");
            gridWindow.appendChild(clone);
            ghosts.push({ el: clone, item, shiftUnit });
        });
    });
}

/**
 * Updates the visual `transform` of all items (and their ghost clones)
 * along the active row or column while the user is dragging.
 */
function updateDragVisuals() {
    const isX = dragAxis === "x";
    const totalSize = isX ? COLS : ROWS;

    items.forEach((item) => {
        if (!isItemInActiveLine(item)) return;

        item.el.style.transition = "none";
        const baseCoord = isX ? item.c : item.r;
        const visPos = wrap(baseCoord + currentDragShift, totalSize);

        setCellTransform(
            item.el,
            isX ? item.r : visPos,
            isX ? visPos : item.c,
        );
    });

    ghosts.forEach((g) => {
        g.el.style.transition = "none";
        const item = g.item;
        const baseCoord = isX ? item.c : item.r;
        const parentVisPos = wrap(baseCoord + currentDragShift, totalSize);
        const ghostPos = parentVisPos + g.shiftUnit;

        setCellTransform(
            g.el,
            isX ? item.r : ghostPos,
            isX ? ghostPos : item.c,
        );
    });
}

/**
 * Releases the drag: snaps every cell in the active row/column to the nearest
 * integer slot, updates logical (r, c) coordinates, cleans up ghosts, checks
 * for matches, and saves the new arrangement.
 */
function onPointerUp() {
    if (!isDragging) return;
    isDragging = false;

    // If the user just clicked without sliding past the threshold, nothing to snap
    if (!dragAxis) {
        dragIndex = null;
        return;
    }

    const isX = dragAxis === "x";
    const totalSize = isX ? COLS : ROWS;
    const intShift = Math.round(currentDragShift);

    items.forEach((item) => {
        if (!isItemInActiveLine(item)) return;

        const baseCoord = isX ? item.c : item.r;

        // Where the tile currently sits visually (0 .. totalSize)
        const visPos = wrap(baseCoord + currentDragShift, totalSize);

        // Where the tile belongs logically after snapping (0 .. totalSize - 1)
        const wrappedTarget = wrap(baseCoord + intShift, totalSize);

        // Pick the nearest equivalent target so we don't animate backwards
        // across the whole board when snapping near the wrap boundary.
        const k = Math.round((visPos - wrappedTarget) / totalSize);
        const finalTarget = wrappedTarget + k * totalSize;

        item.tempTarget = finalTarget;

        // Animate to the snap target
        item.el.style.transition = SNAP_TRANSITION;
        setCellTransform(
            item.el,
            isX ? item.r : finalTarget,
            isX ? finalTarget : item.c,
        );

        // Commit new logical coordinate
        if (isX) {
            item.c = wrappedTarget;
        } else {
            item.r = wrappedTarget;
        }
        updatePositionAttributes(item.el, item.r, item.c);

        // If we animated past the edge (e.g. to column 8 instead of 0),
        // silently teleport back to the canonical [0..totalSize-1] slot on finish.
        if (finalTarget !== wrappedTarget) {
            item.el.addEventListener(
                "transitionend",
                () => {
                    item.el.style.transition = "none";
                    setCellTransform(item.el, item.r, item.c);
                },
                { once: true },
            );
        }
    });

    // Snap ghosts alongside their parent tiles
    ghosts.forEach((g) => {
        const item = g.item;
        if (item.tempTarget === undefined) return;

        g.el.style.transition = SNAP_TRANSITION;
        const ghostTarget = item.tempTarget + g.shiftUnit;
        setCellTransform(
            g.el,
            isX ? item.r : ghostTarget,
            isX ? ghostTarget : item.c,
        );
    });

    // Remove ghost clones after the 150ms snap transition finishes
    const finishedGhosts = [...ghosts];
    setTimeout(() => {
        finishedGhosts.forEach((g) => g.el.remove());
        if (ghosts.length > 0 && ghosts[0] === finishedGhosts[0]) {
            ghosts = [];
        }
    }, 300);

    dragAxis = null;
    dragIndex = null;
    currentDragShift = 0;

    checkMatches();
    saveCurrentGrid();
}

/* ==========================================================================
   6. MATCH CHECKING ("aulerius" sequence & future page transformation hook)
   ========================================================================== */

/**
 * Checks whether any sequence in MATCH_RULES is partially or fully connected.
 * - Any contiguous sub-chain of 2+ letters starting from `name1` gets `.activated`.
 * - When the full chain is connected, `onRuleCompleted(rule)` is called.
 */
function checkMatches() {
    items.forEach((item) => {
        if (item.key) item.el.classList.remove("activated");
    });

    MATCH_RULES.forEach((rule) => {
        const chain = rule.chain;
        if (!chain || chain.length === 0) return;

        let isSolved = false;

        if (rule.type === "free") {
            let matchedLinks = 0;

            for (let i = 1; i < chain.length; i++) {
                const prev = items.find((k) => k.key === chain[i - 1].key);
                const next = items.find((k) => k.key === chain[i].key);

                if (prev && next && isNeighbor(prev, next, chain[i].dir)) {
                    prev.el.classList.add("activated");
                    next.el.classList.add("activated");
                    matchedLinks++;
                }
            }

            isSolved = matchedLinks === chain.length - 1;
        } else {
            // Default: "continuous" (must connect uninterrupted from chain[0])
            const startItem = items.find((i) => i.key === chain[0].key);
            if (!startItem) return;

            const validSequence = [startItem];
            let current = startItem;

            for (let i = 1; i < chain.length; i++) {
                const step = chain[i];
                const next = items.find((k) => k.key === step.key);

                if (next && isNeighbor(current, next, step.dir)) {
                    validSequence.push(next);
                    current = next;
                } else {
                    break;
                }
            }

            // Light up partial progress once at least 2 tiles in the chain connect
            if (validSequence.length >= 2) {
                validSequence.forEach((item) => item.el.classList.add("activated"));
            }

            isSolved = validSequence.length === chain.length;
        }

        // Full sequence completed — hook for future page transformation
        gridWindow.classList.toggle("solved", isSolved);
    });
}

function isNeighbor(itemA, itemB, dir) {
    let tr = itemA.r;
    let tc = itemA.c;

    if (dir === "right") tc += 1;
    else if (dir === "left") tc -= 1;
    else if (dir === "down") tr += 1;
    else if (dir === "up") tr -= 1;

    return itemB.r === wrap(tr, ROWS) && itemB.c === wrap(tc, COLS);
}

init();
