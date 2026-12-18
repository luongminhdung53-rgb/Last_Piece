import { auth, db } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const GUITAR_BRANDS = ['Gibson', 'Fender', 'Epiphone', 'Kramer', 'PRS'];

let currentUser = null;
let currentProduct = null;
let cartItems = [];
let selectedQty = 1;
let feedbackTimer = null;
let guitarCatalogCache = null;

// Runs once product.html finishes loading
document.addEventListener('DOMContentLoaded', () => {
  cartItems = [];
  updateCartBadge();
  setupQuantityControls();
  setupDirectSearchRedirect();

  let addBtn = document.getElementById('add-to-cart-btn');
  if (addBtn) {
    addBtn.addEventListener('click', handleAddToCart);
  }

  // Reset cached cart on auth change, then load the signed-in user's cart from Firestore
  onAuthStateChanged(auth, async (user) => {
    cartItems = [];
    syncLocalCache();
    updateCartBadge();

    currentUser = user || null;
    updateNavbarUser(currentUser);

    if (currentUser) {
      await loadCartFromFirestore(currentUser.uid);
    }
    updateCartBadge();
  });

  loadProductFromFirestore();
});

// ============================================================================
// [SEARCH REDIRECT] Jumps straight to product.html on exact/single guitar match
// ============================================================================
function normalizeSearchText(value = '') {
  return String(value).toLowerCase().trim().replace(/\s+/g, ' ');
}

async function loadGuitarCatalogForSearch() {
  if (Array.isArray(window.guitarentCatalog) && window.guitarentCatalog.length > 0) {
    return window.guitarentCatalog;
  }
  if (guitarCatalogCache && guitarCatalogCache.length > 0) {
    return guitarCatalogCache;
  }

  const items = [];
  for (const brand of GUITAR_BRANDS) {
    try {
      const snap = await getDocs(collection(db, brand));
      snap.forEach((docSnap) => {
        const data = docSnap.data() || {};
        items.push({
          id: docSnap.id,
          brand: data.brand || brand,
          name: data.name || data.title || data.model || ''
        });
      });
    } catch (error) {
      console.warn(`[Search Redirect] Could not read collection "${brand}":`, error.code || error.message);
    }
  }

  guitarCatalogCache = items;
  window.guitarentCatalog = items;
  return items;
}

function findDirectGuitarMatch(query, catalog = []) {
  const q = normalizeSearchText(query);
  if (!q || !Array.isArray(catalog) || catalog.length === 0) return null;

  const exact = catalog.find((item) => {
    const name = normalizeSearchText(item.name || item.title || '');
    const id = normalizeSearchText(item.id || '');
    return name === q || id === q;
  });
  if (exact) return exact;

  const partials = catalog.filter((item) =>
    normalizeSearchText(item.name || item.title || '').includes(q)
  );
  return partials.length === 1 ? partials[0] : null;
}

function setupDirectSearchRedirect() {
  const searchForm = document.getElementById('search-form');
  const searchInput = document.getElementById('search-input');
  if (!searchForm || !searchInput) return;

  // Warm the catalog cache in the background
  loadGuitarCatalogForSearch();

  searchForm.addEventListener('submit', async (e) => {
    const query = searchInput.value.trim();
    if (!query) return;

    const catalog = await loadGuitarCatalogForSearch();
    const match = findDirectGuitarMatch(query, catalog);
    if (!match) return; // Let the normal search UI handle broader queries

    e.preventDefault();
    e.stopImmediatePropagation();

    const brand = encodeURIComponent(match.brand || '');
    const id = encodeURIComponent(match.id || '');
    window.location.href = brand
      ? `product.html?id=${id}&brand=${brand}`
      : `product.html?id=${id}`;
  }, true);
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Updates navbar auth link (user name or Sign In)
// ============================================================================
function updateNavbarUser(user) {
  let authContainer = document.getElementById('nav-auth-container');
  if (!authContainer) return;

  if (!user) {
    authContainer.innerHTML = `<a href="Sign_in.html" id="button">Sign In</a>`;
    return;
  }

  let displayName = user.displayName
    ? user.displayName.split(' ')[0]
    : (user.email ? user.email.split('@')[0] : 'Account');

  authContainer.innerHTML = `
    <a href="profile.html" id="button" style="background-color: #d4a853; color: #3b240b;">
      ${displayName}
    </a>
  `;
}

function normalizeCartItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => ({
    ...item,
    price: Number(item.price) || 0,
    quantity: Number(item.quantity) || 1
  }));
}

function syncLocalCache() {
  localStorage.setItem('guitarentCart', JSON.stringify(cartItems));
  localStorage.setItem('cart', JSON.stringify(cartItems));
}

// ============================================================================
// [GETS DATA FROM FIRESTORE] Loads user cart items from "carts/{uid}"
// ============================================================================
async function loadCartFromFirestore(uid) {
  if (!uid) return;
  try {
    let cartRef = doc(db, 'carts', uid);
    let cartSnap = await getDoc(cartRef);

    if (cartSnap.exists()) {
      let data = cartSnap.data();
      cartItems = normalizeCartItems(data.items);
    } else {
      cartItems = [];
    }

    syncLocalCache();
    updateCartBadge();
  } catch (error) {
    console.error("Failed to load user cart:", error.code, error.message);
  }
}

// ============================================================================
// [WRITES DATA TO FIRESTORE] Saves updated cart items to "carts/{uid}"
// ============================================================================
async function saveCartToFirestore(uid, items) {
  if (!uid) return;
  try {
    let cartRef = doc(db, 'carts', uid);
    await setDoc(cartRef, {
      userId: uid,
      items: items,
      updatedAt: serverTimestamp()
    }, { merge: true });
  } catch (error) {
    console.error("Failed to save cart to Firestore:", error.code, error.message);
  }
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Updates the Cart (X) badge in the navbar
// ============================================================================
function updateCartBadge() {
  let totalQty = cartItems.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
  let badge = document.getElementById('cart-count');
  if (badge) {
    badge.textContent = totalQty;
  }
}

// ============================================================================
// [GETS DATA FROM FIRESTORE] Fetches guitar details using ?id=...&brand=...
// ============================================================================
async function loadProductFromFirestore() {
  let params = new URLSearchParams(window.location.search);
  let productId = params.get('id');
  let brandParam = params.get('brand');

  let loadingBox = document.getElementById('product-loading');
  let detailView = document.getElementById('product-detail-view');

  if (!productId) {
    if (loadingBox) loadingBox.innerHTML = "<h3>Missing guitar ID in URL.</h3>";
    return;
  }

  let brandsToCheck = brandParam
    ? [brandParam]
    : GUITAR_BRANDS;

  try {
    for (let brandName of brandsToCheck) {
      let guitarRef = doc(db, brandName, productId);
      let guitarSnap = await getDoc(guitarRef);

      if (guitarSnap.exists()) {
        let data = guitarSnap.data();
        currentProduct = {
          id: guitarSnap.id,
          brand: data.brand || brandName,
          name: data.name || "Unnamed Guitar",
          price: Number(data.price) || 0,
          img: data.url || data.image || data.img || "",
          description: data.desc || data.description || "No description available."
        };
        break;
      }
    }

    if (!currentProduct) {
      if (loadingBox) loadingBox.innerHTML = "<h3>Guitar not found in catalog.</h3>";
      return;
    }

    renderProductDetails(currentProduct);

    if (loadingBox) loadingBox.classList.add('is-hidden');
    if (detailView) detailView.classList.remove('is-hidden');
  } catch (error) {
    console.error("Failed to load guitar:", error.code, error.message);
    if (loadingBox) {
      loadingBox.innerHTML = `<h3>Error loading guitar: ${error.message}</h3>`;
    }
  }
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Renders guitar details onto product.html
// ============================================================================
function renderProductDetails(guitar) {
  document.title = `${guitar.name} - Guitarent`;

  let wrapperEl = document.querySelector('.product-wrapper');
  let brandEl = document.getElementById('product-brand');
  let nameEl = document.getElementById('product-name');
  let priceEl = document.getElementById('product-price');
  let descEl = document.getElementById('product-desc');
  let imgEl = document.getElementById('product-img');

  if (wrapperEl) {
    wrapperEl.setAttribute('data-brand', guitar.brand);
  }
  if (brandEl) brandEl.textContent = guitar.brand;
  if (nameEl) nameEl.textContent = guitar.name;
  if (priceEl) priceEl.textContent = `$${Number(guitar.price).toLocaleString()}`;
  if (descEl) descEl.textContent = guitar.description;
  if (imgEl) {
    imgEl.src = guitar.img;
    imgEl.alt = guitar.name;
  }
}

function setupQuantityControls() {
  let minusBtn = document.getElementById('qty-minus');
  let plusBtn = document.getElementById('qty-plus');
  let qtyInput = document.getElementById('qty-input');

  if (minusBtn) {
    minusBtn.addEventListener('click', () => {
      if (selectedQty > 1) {
        selectedQty -= 1;
        if (qtyInput) qtyInput.value = selectedQty;
      }
    });
  }

  if (plusBtn) {
    plusBtn.addEventListener('click', () => {
      selectedQty += 1;
      if (qtyInput) qtyInput.value = selectedQty;
    });
  }
}

// ============================================================================
// [WRITES DATA TO FIRESTORE] Adds selected guitar to cart & syncs "carts/{uid}"
// ============================================================================
async function handleAddToCart() {
  if (!currentProduct) return;

  let addBtn = document.getElementById('add-to-cart-btn');
  let feedbackEl = document.getElementById('cart-feedback');

  if (addBtn) {
    addBtn.disabled = true;
    addBtn.style.backgroundColor = '#2e7d32';
    addBtn.style.color = '#ffffff';
    addBtn.textContent = 'Added!';
  }

  if (feedbackEl) {
    feedbackEl.style.color = '#1b5e20';
    feedbackEl.textContent = 'The product has been added to cart!';
  }

  if (feedbackTimer) {
    clearTimeout(feedbackTimer);
  }

  feedbackTimer = setTimeout(() => {
    if (addBtn) {
      addBtn.style.backgroundColor = '';
      addBtn.style.color = '';
      addBtn.textContent = 'Add to Cart';
      addBtn.disabled = false;
    }
    if (feedbackEl) {
      feedbackEl.textContent = '';
    }
  }, 1000);

  let existingIndex = cartItems.findIndex(
    (item) => item.id === currentProduct.id && item.brand === currentProduct.brand
  );

  if (existingIndex !== -1) {
    cartItems[existingIndex].quantity = (Number(cartItems[existingIndex].quantity) || 1) + selectedQty;
  } else {
    cartItems.push({
      id: currentProduct.id,
      brand: currentProduct.brand,
      name: currentProduct.name,
      price: Number(currentProduct.price) || 0,
      img: currentProduct.img,
      quantity: selectedQty
    });
  }

  syncLocalCache();
  updateCartBadge();

  if (currentUser) {
    await saveCartToFirestore(currentUser.uid, cartItems);
  }
}