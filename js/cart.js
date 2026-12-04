import { auth, db } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  collection,
  addDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

let cartItems = [];
let currentUser = null;
let pendingOrderTotals = null;

document.addEventListener('DOMContentLoaded', () => {
  watchNavbarChanges();
  renderCart();
  updateCartBadge();

  onAuthStateChanged(auth, async (user) => {
    // Clear previous session's in-memory & cached cart immediately on auth change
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

function renderCart() {
  const emptyMsg = document.getElementById('empty-cart-msg');
  const itemsContainer = document.getElementById('cart-items-container');
  const summaryBox = document.getElementById('cart-summary');
  const subtotalEl = document.getElementById('cart-subtotal');

  if (!itemsContainer) return;

  if (cartItems.length === 0) {
    if (emptyMsg) emptyMsg.style.display = 'block';
    itemsContainer.innerHTML = '';
    if (summaryBox) summaryBox.style.display = 'none';
    return;
  }

  if (emptyMsg) emptyMsg.style.display = 'none';
  if (summaryBox) summaryBox.style.display = 'block';

  let subtotal = 0;
  itemsContainer.innerHTML = cartItems.map((item, index) => {
    const qty = Number(item.quantity) || 1;
    const itemTotal = Number(item.price) * qty;
    const imageSrc = item.img || item.image || item.url || '';
    subtotal += itemTotal;

    return `
      <div class="product-wrapper" style="margin-bottom: 20px; grid-template-columns: 140px 1fr auto; align-items: center; padding: 20px;">
        <div style="width: 120px; height: 120px; display: flex; align-items: center; justify-content: center; background: #3b240b; border-radius: 8px; padding: 10px;">
          <img src="${imageSrc}" alt="${item.name}" style="max-width: 100%; max-height: 100%; object-fit: contain;">
        </div>
        <div>
          <span class="brand-badge">${item.brand || 'Guitar'}</span>
          <h3 style="margin: 5px 0; font-size: 22px;">${item.name}</h3>
          <p class="price-tag" style="font-size: 20px; margin: 0;">$${Number(item.price).toLocaleString()}</p>
        </div>
        <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 12px;">
          <div class="quantity-selector">
            <button onclick="window.changeItemQty(${index}, -1)">-</button>
            <input type="number" value="${qty}" readonly>
            <button onclick="window.changeItemQty(${index}, 1)">+</button>
          </div>
          <button onclick="window.removeCartItem(${index})" style="background-color: #840c0c; color: wheat; border: none; border-radius: 8px; padding: 8px 14px; font-weight: bold; cursor: pointer;">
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

async function handleCheckoutClick() {
  if (!currentUser || cartItems.length === 0) return;

  const successBox = document.getElementById('checkout-success-box');
  if (successBox) successBox.style.display = 'none';

  try {
    const userRef = doc(db, 'users', currentUser.uid);
    const userSnap = await getDoc(userRef);
    const userData = userSnap.exists() ? userSnap.data() : {};

    const hasValidPhone = typeof userData.phone === 'number' && Number.isSafeInteger(userData.phone) && userData.phone > 0;
    const hasAddress = typeof userData.shippingAddress === 'string' && userData.shippingAddress.trim().length > 0;

    pendingOrderTotals = getCartTotals();

    if (hasValidPhone && hasAddress) {
      await finalizeOrder(userData.phone, userData.shippingAddress.trim(), pendingOrderTotals.totalAmount);
    } else {
      const shippingBox = document.getElementById('shipping-form-box');
      if (shippingBox) {
        shippingBox.style.display = 'block';
        shippingBox.scrollIntoView({ behavior: 'smooth' });
      }
    }
  } catch (error) {
    console.error("Checkout check failed:", error.code, error.message);
    alert("Could not start checkout: " + error.message);
  }
}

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
    await setDoc(userRef, {
      phone: phoneNumber,
      shippingAddress: shippingAddress,
      updatedAt: serverTimestamp()
    }, { merge: true });

    const shippingBox = document.getElementById('shipping-form-box');
    if (shippingBox) shippingBox.style.display = 'none';

    const totals = pendingOrderTotals || getCartTotals();
    await finalizeOrder(phoneNumber, shippingAddress, totals.totalAmount);
  } catch (error) {
    console.error("Saving shipping details failed:", error.code, error.message);
    alert("Could not save delivery details: " + error.message);
  }
}

async function finalizeOrder(phoneNumber, shippingAddress, totalAmount) {
  const ordersRef = collection(db, 'orders');
  await addDoc(ordersRef, {
    userId: currentUser.uid,
    items: cartItems,
    totalAmount: totalAmount,
    phone: phoneNumber,
    shippingAddress: shippingAddress,
    status: 'Completed',
    createdAt: serverTimestamp()
  });

  pendingOrderTotals = null;
  cartItems = [];
  await saveAndRender();

  const successBox = document.getElementById('checkout-success-box');
  if (successBox) {
    successBox.style.display = 'block';
    successBox.scrollIntoView({ behavior: 'smooth' });
  }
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