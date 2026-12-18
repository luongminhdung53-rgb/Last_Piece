import { auth, db } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  collection,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

let cartItems = [];
let currentUser = null;
let pendingOrderTotals = null;

function setElementVisibility(el, visible) {
  if (!el) return;
  el.classList.toggle('is-hidden', !visible);
  el.style.display = visible ? '' : 'none';
}

// Runs once cart.html finishes loading
document.addEventListener('DOMContentLoaded', () => {
  watchNavbarChanges();
  renderCart();
  updateCartBadge();

  // Clear previous session cart on auth change, redirect if signed out, or load user's cart
  onAuthStateChanged(auth, async (user) => {
    cartItems = [];
    syncLocalCache();
    renderCart();
    updateCartBadge();

    if (!user) {
      currentUser = null;
      window.location.href = 'Sign_in.html';
      return;
    }

    currentUser = user;
    updateNavbarUser(user);
    await loadCartFromFirestore(user.uid);
    updateCartBadge();
  });

  const checkoutBtn = document.getElementById('checkout-btn');
  if (checkoutBtn) {
    checkoutBtn.addEventListener('click', handleCheckoutClick);
  }

  const shippingForm = document.getElementById('shipping-details-form');
  if (shippingForm) {
    shippingForm.addEventListener('submit', handleShippingSubmit);
  }
});

// ============================================================================
// [GETS DATA FROM FIRESTORE] Loads cart items for the active user from "carts/{uid}"
// ============================================================================
async function loadCartFromFirestore(uid) {
  try {
    const cartRef = doc(db, 'carts', uid);
    const cartSnap = await getDoc(cartRef);

    if (cartSnap.exists()) {
      const data = cartSnap.data();
      cartItems = normalizeCartItems(data.items);
    } else {
      cartItems = [];
    }

    syncLocalCache();
    renderCart();
    updateCartBadge();
  } catch (error) {
    console.error("Failed to load cart from Firestore:", error.code, error.message);
  }
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Updates navbar user link and cart badge count
// ============================================================================
function updateNavbarUser(user) {
  const authContainer = document.getElementById('nav-auth-container');
  if (!authContainer) return;

  const displayName = user.displayName
    ? user.displayName.split(' ')[0]
    : user.email.split('@')[0];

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

function loadFromLocalCache() {
  const savedGuitarentCart = JSON.parse(localStorage.getItem('guitarentCart'));
  const savedGenericCart = JSON.parse(localStorage.getItem('cart'));

  if (Array.isArray(savedGuitarentCart) && savedGuitarentCart.length > 0) {
    cartItems = normalizeCartItems(savedGuitarentCart);
  } else if (Array.isArray(savedGenericCart) && savedGenericCart.length > 0) {
    cartItems = normalizeCartItems(savedGenericCart);
  } else {
    cartItems = [];
  }

  renderCart();
  updateCartBadge();
}

// ============================================================================
// [WRITES DATA TO FIRESTORE] Persists cart items to "carts/{uid}"
// ============================================================================
async function saveCartToFirestore(uid, items) {
  if (!uid) return;
  try {
    const cartRef = doc(db, 'carts', uid);
    await setDoc(cartRef, {
      items: items,
      updatedAt: serverTimestamp()
    }, { merge: true });
  } catch (error) {
    console.error("Failed to save cart to Firestore:", error.code, error.message);
  }
}

function syncLocalCache() {
  localStorage.setItem('guitarentCart', JSON.stringify(cartItems));
  localStorage.setItem('cart', JSON.stringify(cartItems));
}

// ============================================================================
// [PUTS DATA OUT TO WEBSITE] Renders cart item cards, empty state, and subtotal
// ============================================================================
function renderCart() {
  const emptyMsg = document.getElementById('empty-cart-msg');
  const itemsContainer = document.getElementById('cart-items-container');
  const summaryBox = document.getElementById('cart-summary');
  const subtotalEl = document.getElementById('cart-subtotal');

  if (!itemsContainer) return;

  if (cartItems.length === 0) {
    setElementVisibility(emptyMsg, true);
    itemsContainer.innerHTML = '';
    setElementVisibility(summaryBox, false);
    return;
  }

  setElementVisibility(emptyMsg, false);
  setElementVisibility(summaryBox, true);

  let subtotal = 0;
  itemsContainer.innerHTML = cartItems.map((item, index) => {
    const qty = Number(item.quantity) || 1;
    const itemTotal = Number(item.price) * qty;
    const imageSrc = item.img || item.image || item.url || '';
    subtotal += itemTotal;

    return `
      <div class="product-wrapper">
        <div>
          <img src="${imageSrc}" alt="${item.name}">
        </div>
        <div>
          <span class="brand-badge">${item.brand || 'Guitar'}</span>
          <h3>${item.name}</h3>
          <p class="price-tag">$${Number(item.price).toLocaleString()}</p>
        </div>
        <div>
          <div class="quantity-selector">
            <button type="button" onclick="window.changeItemQty(${index}, -1)">-</button>
            <input type="number" value="${qty}" readonly>
            <button type="button" onclick="window.changeItemQty(${index}, 1)">+</button>
          </div>
          <button type="button" onclick="window.removeCartItem(${index})">
            Remove
          </button>
        </div>
      </div>
    `;
  }).join('');

  if (subtotalEl) subtotalEl.textContent = `$${subtotal.toLocaleString()}`;
}

window.changeItemQty = async function(index, change) {
  if (!cartItems[index]) return;
  cartItems[index].quantity = (Number(cartItems[index].quantity) || 1) + change;

  if (cartItems[index].quantity <= 0) {
    cartItems.splice(index, 1);
  }

  await saveAndRender();
};

window.removeCartItem = async function(index) {
  cartItems.splice(index, 1);
  await saveAndRender();
};

async function saveAndRender() {
  syncLocalCache();
  renderCart();
  updateCartBadge();

  if (currentUser) {
    await saveCartToFirestore(currentUser.uid, cartItems);
  }
}

function getCartTotals() {
  const totalAmount = cartItems.reduce((sum, item) => {
    return sum + (Number(item.price) || 0) * (Number(item.quantity) || 1);
  }, 0);

  const totalQuantity = cartItems.reduce((sum, item) => {
    return sum + (Number(item.quantity) || 1);
  }, 0);

  return { totalAmount, totalQuantity };
}

function resolveCustomerIdentity(userData = {}) {
  const fullName =
    (typeof userData.fullName === 'string' && userData.fullName.trim()) ||
    (currentUser?.displayName && currentUser.displayName.trim()) ||
    (currentUser?.email ? currentUser.email.split('@')[0] : 'Customer');

  const email =
    (currentUser?.email && currentUser.email.trim()) ||
    (typeof userData.email === 'string' && userData.email.trim()) ||
    '';

  return { fullName, email };
}

function normalizeCustomOrderId(rawValue, fallbackDocId = '') {
  const cleaned = String(rawValue || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-_]/g, '')
    .slice(0, 24);

  if (cleaned) return cleaned;

  const fallbackClean = String(fallbackDocId || '').replace(/[^a-zA-Z0-9]/g, '');
  return fallbackClean ? `GT-${fallbackClean.slice(-6).toUpperCase()}` : 'ORD-UNKNOWN';
}

// ============================================================================
// [GETS DATA FROM FIRESTORE] Checks "users/{uid}" for saved phone & address
// ============================================================================
async function handleCheckoutClick() {
  if (!currentUser || cartItems.length === 0) return;

  const successBox = document.getElementById('checkout-success-box');
  setElementVisibility(successBox, false);

  try {
    const userRef = doc(db, 'users', currentUser.uid);
    const userSnap = await getDoc(userRef);
    const userData = userSnap.exists() ? userSnap.data() : {};

    const hasValidPhone =
      typeof userData.phone === 'number' &&
      Number.isSafeInteger(userData.phone) &&
      userData.phone > 0;
    const hasAddress =
      typeof userData.shippingAddress === 'string' &&
      userData.shippingAddress.trim().length > 0;

    pendingOrderTotals = getCartTotals();

    if (hasValidPhone && hasAddress) {
      const { fullName, email } = resolveCustomerIdentity(userData);

      await setDoc(userRef, {
        fullName,
        email,
        updatedAt: serverTimestamp()
      }, { merge: true });

      await finalizeOrder({
        fullName,
        email,
        phone: userData.phone,
        shippingAddress: userData.shippingAddress.trim(),
        totalAmount: pendingOrderTotals.totalAmount
      });
    } else {
      const shippingBox = document.getElementById('shipping-form-box');
      setElementVisibility(shippingBox, true);
      shippingBox?.scrollIntoView({ behavior: 'smooth' });
    }
  } catch (error) {
    console.error("Checkout check failed:", error.code, error.message);
    alert("Could not start checkout: " + error.message);
  }
}

// ============================================================================
// [WRITES DATA TO FIRESTORE] Saves first-time shipping info to "users/{uid}"
// ============================================================================
async function handleShippingSubmit(e) {
  e.preventDefault();
  if (!currentUser || cartItems.length === 0) return;

  const phoneInput = document.getElementById('checkout-phone');
  const addressInput = document.getElementById('checkout-address');

  const rawDigits = phoneInput ? phoneInput.value.replace(/\D/g, '') : '';
  const phoneNumber = rawDigits ? Number(rawDigits) : null;
  const shippingAddress = addressInput ? addressInput.value.trim() : '';

  if (!phoneNumber || !Number.isSafeInteger(phoneNumber)) {
    alert('Please enter a valid numeric phone number.');
    return;
  }

  if (!shippingAddress) {
    alert('Please enter a shipping address.');
    return;
  }

  try {
    const userRef = doc(db, 'users', currentUser.uid);
    const userSnap = await getDoc(userRef);
    const existingData = userSnap.exists() ? userSnap.data() : {};
    const { fullName, email } = resolveCustomerIdentity(existingData);

    await setDoc(userRef, {
      fullName,
      email,
      phone: phoneNumber,
      shippingAddress,
      updatedAt: serverTimestamp()
    }, { merge: true });

    const shippingBox = document.getElementById('shipping-form-box');
    setElementVisibility(shippingBox, false);

    const totals = pendingOrderTotals || getCartTotals();
    await finalizeOrder({
      fullName,
      email,
      phone: phoneNumber,
      shippingAddress,
      totalAmount: totals.totalAmount
    });
  } catch (error) {
    console.error("Saving shipping details failed:", error.code, error.message);
    alert("Could not save delivery details: " + error.message);
  }
}

// ============================================================================
// [WRITES DATA TO FIRESTORE] Creates order in "orders" and clears the cart
// ============================================================================
async function finalizeOrder({ fullName, email, phone, shippingAddress, totalAmount }) {
  const customIdInput = document.getElementById('custom-order-id');
  const orderRef = doc(collection(db, 'orders'));
  const displayId = normalizeCustomOrderId(customIdInput?.value, orderRef.id);

  await setDoc(orderRef, {
    userId: currentUser.uid,
    displayId,
    fullName,
    email,
    phone,
    shippingAddress,
    items: cartItems,
    totalAmount,
    status: 'Completed',
    createdAt: serverTimestamp()
  });

  if (customIdInput) customIdInput.value = '';
  pendingOrderTotals = null;
  cartItems = [];
  await saveAndRender();

  const successBox = document.getElementById('checkout-success-box');
  setElementVisibility(successBox, true);
  successBox?.scrollIntoView({ behavior: 'smooth' });
}

function updateCartBadge() {
  const totalQty = cartItems.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
  const badge = document.getElementById('cart-count');
  if (badge) {
    badge.textContent = totalQty;
  }
}

function watchNavbarChanges() {
  const authContainer = document.getElementById('nav-auth-container');
  const badge = document.getElementById('cart-count');

  if (!authContainer || !badge) return;

  const observer = new MutationObserver(() => {
    const expectedTotal = cartItems.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
    if (badge.textContent !== String(expectedTotal)) {
      badge.textContent = expectedTotal;
    }
  });

  observer.observe(authContainer, { childList: true, subtree: true, characterData: true });
}