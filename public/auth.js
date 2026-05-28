// ===== Gmail Validation =====
function validateGmail(email) {
  return email && email.trim().toLowerCase().endsWith('@gmail.com');
}

function showHint(id, msg, type) {
  const el = document.getElementById(id);
  el.textContent = msg;
  el.className = 'input-hint ' + type;
}

// ===== Toggle Password =====
function togglePassword(inputId, btn) {
  const input = document.getElementById(inputId);
  const isPassword = input.type === 'password';
  input.type = isPassword ? 'text' : 'password';
  btn.innerHTML = isPassword
    ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
    : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
}

// ===== Switch Forms =====
function switchForm(type) {
  document.getElementById('loginForm').classList.toggle('active', type === 'login');
  document.getElementById('signupForm').classList.toggle('active', type === 'signup');
  document.getElementById('loginError').textContent = '';
  document.getElementById('signupError').textContent = '';
}

// ===== Email Input Validation =====
['loginEmail', 'signupEmail'].forEach(id => {
  const input = document.getElementById(id);
  if (!input) return;
  const hintId = id.replace('Email', 'EmailHint').replace('login', 'login').replace('signup', 'signup');
  
  input.addEventListener('input', () => {
    const val = input.value.trim();
    if (!val) {
      showHint(hintId, 'Only @gmail.com addresses are accepted', '');
    } else if (!val.includes('@')) {
      showHint(hintId, 'Only @gmail.com addresses are accepted', '');
    } else if (!validateGmail(val)) {
      showHint(hintId, '✕ Only @gmail.com domain is allowed', 'error');
    } else {
      showHint(hintId, '✓ Valid Gmail address', 'success');
    }
  });

  // Prevent form submission if not gmail - block at input level
  input.addEventListener('blur', () => {
    const val = input.value.trim();
    if (val && !validateGmail(val)) {
      input.setCustomValidity('Only @gmail.com addresses are allowed');
    } else {
      input.setCustomValidity('');
    }
  });
});

// ===== Login =====
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errorEl = document.getElementById('loginError');
  const btn = document.getElementById('loginBtn');

  if (!validateGmail(email)) {
    errorEl.textContent = '⚠ Only @gmail.com email addresses are accepted';
    return;
  }

  btn.disabled = true;
  btn.querySelector('span').textContent = 'Signing in...';

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (data.success) {
      window.location.href = '/dashboard';
    } else {
      errorEl.textContent = '⚠ ' + data.error;
    }
  } catch (err) {
    errorEl.textContent = '⚠ Connection error. Please try again.';
  } finally {
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Sign In';
  }
});

// ===== Signup =====
document.getElementById('signupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('signupName').value.trim();
  const email = document.getElementById('signupEmail').value.trim();
  const password = document.getElementById('signupPassword').value;
  const errorEl = document.getElementById('signupError');
  const btn = document.getElementById('signupBtn');

  if (!validateGmail(email)) {
    errorEl.textContent = '⚠ Only @gmail.com email addresses are accepted';
    return;
  }

  btn.disabled = true;
  btn.querySelector('span').textContent = 'Creating account...';

  try {
    const res = await fetch('/api/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password })
    });
    const data = await res.json();
    if (data.success) {
      window.location.href = '/dashboard';
    } else {
      errorEl.textContent = '⚠ ' + data.error;
    }
  } catch (err) {
    errorEl.textContent = '⚠ Connection error. Please try again.';
  } finally {
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Create Account';
  }
});

// Check if already logged in
(async () => {
  try {
    const res = await fetch('/api/me');
    if (res.ok) window.location.href = '/dashboard';
  } catch {}
})();
