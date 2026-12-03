/**
 * USHER'S SOCIETY — PAF-IAST OPEN DAY 2026 ADMIN PORTAL
 */

const TOKEN_STORAGE_KEY = 'ushers_openday26_admin_token';

let adminToken = '';
let registrationsCache = [];
let activeFilter = 'all';
let pollIntervalId = null;

document.addEventListener('DOMContentLoaded', () => {
  const savedToken = sessionStorage.getItem(TOKEN_STORAGE_KEY);
  if (savedToken) {
    adminToken = savedToken;
    showDashboardView();
  } else {
    showLoginView();
  }
});

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message) {
  const toast = document.getElementById('admin-toast');
  if (!toast) return;
  toast.textContent = message;
  toast.style.display = 'block';
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    toast.style.display = 'none';
  }, 3200);
}

function showLoginView() {
  stopAutoSync();
  document.getElementById('admin-login-screen').style.display = 'block';
  document.getElementById('admin-dashboard-screen').style.display = 'none';
  document.getElementById('btn-admin-logout').style.display = 'none';
  const idEl = document.getElementById('login-id');
  if (idEl) setTimeout(() => idEl.focus(), 80);
}

function showDashboardView() {
  document.getElementById('admin-login-screen').style.display = 'none';
  document.getElementById('admin-dashboard-screen').style.display = 'block';
  document.getElementById('btn-admin-logout').style.display = 'inline-flex';
  fetchRegistrations(false);
  startAutoSync();
}

function startAutoSync() {
  stopAutoSync();
  // Sync every 60s when visible to minimize serverless Fluid Active CPU while staying fresh
  pollIntervalId = setInterval(() => {
    if (adminToken && document.visibilityState !== 'hidden') {
      fetchRegistrations(false);
    }
  }, 60000);
}

function stopAutoSync() {
  if (pollIntervalId) {
    clearInterval(pollIntervalId);
    pollIntervalId = null;
  }
}

async function handleAdminLogin(e) {
  e.preventDefault();
  const errBanner = document.getElementById('login-error-banner');
  if (errBanner) errBanner.style.display = 'none';

  const id = document.getElementById('login-id').value.trim();
  const password = document.getElementById('login-password').value.trim();
  const submitBtn = document.getElementById('btn-login-submit');

  if (submitBtn) submitBtn.disabled = true;

  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, password })
    });

    const data = await res.json();
    if (!res.ok || !data.success || !data.token) {
      throw new Error(data.message || 'Invalid Admin ID or Password.');
    }

    adminToken = data.token;
    sessionStorage.setItem(TOKEN_STORAGE_KEY, adminToken);
    document.getElementById('admin-login-form').reset();
    showDashboardView();
  } catch (err) {
    if (errBanner) {
      errBanner.textContent = err.message || 'Login failed.';
      errBanner.style.display = 'block';
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function handleAdminLogout() {
  sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  adminToken = '';
  registrationsCache = [];
  showLoginView();
}

async function authFetch(url, options = {}) {
  const headers = {
    ...(options.headers || {}),
    Authorization: `Bearer ${adminToken}`
  };
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    handleAdminLogout();
    throw new Error('Session expired. Please sign in again.');
  }
  return res;
}

async function fetchRegistrations(manual) {
  try {
    const res = await authFetch('/api/registrations');
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Fetch error');

    registrationsCache = data.registrations || [];
    updateStatsUI(data.stats);
    applyFilters();

    if (manual) showToast(`Synced ${registrationsCache.length} applicant record(s).`);
  } catch (err) {
    if (manual) showToast(err.message || 'Could not sync data.');
  }
}

function updateStatsUI(stats) {
  if (!stats) return;

  document.getElementById('stat-total').textContent = stats.total || 0;

  document.getElementById('stat-male').textContent = stats.maleCount || 0;
  document.getElementById('stat-male-selected').textContent = `${stats.selectedMale || 0} selected (Team: 30 Male)`;

  document.getElementById('stat-female').textContent = stats.femaleCount || 0;
  document.getElementById('stat-female-selected').textContent = `${stats.selectedFemale || 0} selected (Team: 30 Female)`;

  document.getElementById('stat-selected').textContent = stats.selectedCount || 0;
  document.getElementById('stat-pending').textContent = `${stats.pendingCount || 0} pending review`;

  document.getElementById('count-all').textContent = stats.total || 0;
  document.getElementById('count-selected').textContent = stats.selectedCount || 0;
  document.getElementById('count-pending').textContent = stats.pendingCount || 0;
}

function setFilter(filterKey, btnEl) {
  activeFilter = filterKey;
  document.querySelectorAll('.filter-pill').forEach(p => p.classList.remove('active'));
  if (btnEl) btnEl.classList.add('active');
  applyFilters();
}

function applyFilters() {
  const query = (document.getElementById('admin-search-input')?.value || '').trim().toLowerCase();

  const filtered = registrationsCache.filter(item => {
    if (activeFilter === 'Male' && item.gender !== 'Male') return false;
    if (activeFilter === 'Female' && item.gender !== 'Female') return false;
    if (activeFilter === 'selected' && item.selectionStatus !== 'selected') return false;
    if (activeFilter === 'pending' && item.selectionStatus === 'selected') return false;

    if (!query) return true;
    const haystack = [
      item.fullName,
      item.universityId,
      item.phone,
      item.email,
      item.program,
      item.semester,
      item.city
    ].join(' ').toLowerCase();
    return haystack.includes(query);
  });

  renderDesktopTable(filtered);
  renderMobileCards(filtered);
}

function buildWhatsAppUrl(item) {
  let digits = String(item.whatsappNumber || item.phone || '').replace(/[^\d]/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length === 11) digits = '92' + digits.slice(1);
  else if (digits.startsWith('3') && digits.length === 10) digits = '92' + digits;

  const text = encodeURIComponent(
    `Assalam-o-Alaikum ${item.fullName}, this is USHER'S Society (PAF-IAST). Congratulations! You have been selected as an Usher for Open Day 2026 on Thursday, 10th December 2026. Your assigned duties and further instructions will be shared shortly.`
  );
  return `https://wa.me/${digits}?text=${text}`;
}

function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function renderDesktopTable(list) {
  const tbody = document.getElementById('registrations-tbody');
  if (!tbody) return;

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; padding: 36px; color: var(--text-muted);">No matching participant records found.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map((item, idx) => {
    const isSelected = item.selectionStatus === 'selected';
    const genderClass = item.gender === 'Female' ? 'gender-female' : 'gender-male';
    const waUrl = buildWhatsAppUrl(item);

    return `
      <tr>
        <td>
          <strong style="color: var(--od-navy);">${idx + 1}</strong>
          <div style="font-size: 0.72rem; color: var(--text-muted); margin-top: 2px; white-space: nowrap;">${escapeHtml(formatShortDate(item.submittedAt))}</div>
        </td>
        <td>
          <strong style="color: var(--od-navy);">${escapeHtml(item.fullName)}</strong>
          <div style="font-family: var(--font-mono); font-size: 0.78rem; color: var(--text-secondary); margin-top: 2px;">${escapeHtml(item.universityId)}</div>
        </td>
        <td><span class="gender-badge ${genderClass}">${escapeHtml(item.gender)}</span></td>
        <td>
          <a href="${escapeHtml(waUrl)}" target="_blank" rel="noopener noreferrer" class="whatsapp-btn-link" title="Message ${escapeHtml(item.fullName)} on WhatsApp">
            <span>💬</span>
            <span>${escapeHtml(item.phone)}</span>
          </a>
        </td>
        <td>
          <a href="mailto:${escapeHtml(item.email)}" class="email-link">${escapeHtml(item.email)}</a>
        </td>
        <td>
          <div style="font-weight: 600;">${escapeHtml(item.program)}</div>
          <div style="font-size: 0.76rem; color: var(--text-muted);">${escapeHtml(item.semester)}</div>
        </td>
        <td>${escapeHtml(item.city)}</td>
        <td>
          <button
            type="button"
            class="status-toggle-btn ${isSelected ? 'is-selected' : 'is-pending'}"
            onclick="toggleSelectionStatus(${item.id}, '${isSelected ? 'pending' : 'selected'}')"
            title="Click to toggle selection status"
          >
            ${isSelected ? '✓ Selected' : 'Select'}
          </button>
        </td>
        <td>
          <button
            type="button"
            class="btn-row-delete"
            onclick="deleteSingleRegistration(${item.id}, '${escapeHtml(item.fullName).replace(/'/g, "\\'")}')"
          >
            🗑️ Delete
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function renderMobileCards(list) {
  const container = document.getElementById('mobile-cards-container');
  if (!container) return;

  if (!list.length) {
    container.innerHTML = `<div style="text-align: center; padding: 30px; color: var(--text-muted);">No matching participant records found.</div>`;
    return;
  }

  container.innerHTML = list.map(item => {
    const isSelected = item.selectionStatus === 'selected';
    const genderClass = item.gender === 'Female' ? 'gender-female' : 'gender-male';
    const waUrl = buildWhatsAppUrl(item);

    return `
      <div class="mobile-applicant-card">
        <div class="mobile-card-top">
          <div>
            <div class="mobile-card-name">${escapeHtml(item.fullName)}</div>
            <div style="font-family: var(--font-mono); font-size: 0.78rem; color: var(--text-muted);">${escapeHtml(item.universityId)}</div>
          </div>
          <span class="gender-badge ${genderClass}">${escapeHtml(item.gender)}</span>
        </div>

        <div class="mobile-card-meta-grid">
          <div class="mobile-card-meta-item">
            <span>Program</span>
            ${escapeHtml(item.program)}
          </div>
          <div class="mobile-card-meta-item">
            <span>Semester &amp; City</span>
            ${escapeHtml(item.semester)} • ${escapeHtml(item.city)}
          </div>
          <div class="mobile-card-meta-item" style="grid-column: 1 / -1;">
            <span>Email</span>
            <a href="mailto:${escapeHtml(item.email)}" class="email-link">${escapeHtml(item.email)}</a>
          </div>
        </div>

        <div>
          <a href="${escapeHtml(waUrl)}" target="_blank" rel="noopener noreferrer" class="whatsapp-btn-link" style="width: 100%; justify-content: center; padding: 8px 12px;">
            <span>💬 WhatsApp:</span>
            <span>${escapeHtml(item.phone)}</span>
          </a>
        </div>

        <div class="mobile-card-actions">
          <span style="font-size: 0.74rem; color: var(--text-muted);">${escapeHtml(formatShortDate(item.submittedAt))}</span>
          <div style="display: flex; gap: 8px;">
            <button
              type="button"
              class="status-toggle-btn ${isSelected ? 'is-selected' : 'is-pending'}"
              onclick="toggleSelectionStatus(${item.id}, '${isSelected ? 'pending' : 'selected'}')"
            >
              ${isSelected ? '✓ Selected' : 'Select'}
            </button>
            <button
              type="button"
              class="btn-row-delete"
              onclick="deleteSingleRegistration(${item.id}, '${escapeHtml(item.fullName).replace(/'/g, "\\'")}')"
            >
              🗑️ Delete
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

async function toggleSelectionStatus(id, nextStatus) {
  try {
    const res = await authFetch(`/api/registrations/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Update failed');

    showToast(nextStatus === 'selected' ? `Marked ${data.registration.fullName} as Selected.` : `Moved ${data.registration.fullName} to Pending.`);
    await fetchRegistrations(false);
  } catch (err) {
    alert(err.message || 'Could not update status.');
  }
}

async function deleteSingleRegistration(id, name) {
  if (!confirm(`Delete "${name}" permanently from the database?`)) return;

  try {
    const res = await authFetch(`/api/registrations/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Delete failed');

    showToast(`Deleted "${name}".`);
    await fetchRegistrations(false);
  } catch (err) {
    alert(err.message || 'Could not delete record.');
  }
}

async function deleteByStatus(status) {
  const targetLabel = status === 'selected' ? 'SELECTED' : 'PENDING';
  const count = registrationsCache.filter(r =>
    status === 'selected' ? r.selectionStatus === 'selected' : r.selectionStatus !== 'selected'
  ).length;

  if (!count) {
    showToast(`No ${status} records to delete.`);
    return;
  }

  const confirmed = confirm(
    `Are you sure you want to permanently delete ALL ${count} ${targetLabel} request(s)?\n\nThis action cannot be undone.`
  );
  if (!confirmed) return;

  try {
    const res = await authFetch(`/api/registrations?status=${encodeURIComponent(status)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Delete failed');

    showToast(`Deleted all ${data.deletedCount ?? count} ${status} record(s).`);
    await fetchRegistrations(false);
  } catch (err) {
    alert(err.message || `Could not delete ${status} records.`);
  }
}

async function deleteAllRegistrations() {
  if (!registrationsCache.length) {
    showToast('No records to delete.');
    return;
  }

  const confirmed = confirm(
    `Are you sure you want to permanently delete ALL ${registrationsCache.length} participant records?\n\nThis action cannot be undone.`
  );
  if (!confirmed) return;

  try {
    const res = await authFetch('/api/registrations', { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.message || 'Bulk delete failed');

    showToast('All participant records deleted permanently.');
    await fetchRegistrations(false);
  } catch (err) {
    alert(err.message || 'Could not clear records.');
  }
}

async function downloadExcelWorkbook() {
  if (!registrationsCache.length) {
    showToast('No participant records to export yet.');
    return;
  }

  const params = new URLSearchParams();
  if (activeFilter === 'Male' || activeFilter === 'Female') {
    params.set('gender', activeFilter);
  } else if (activeFilter === 'selected' || activeFilter === 'pending') {
    params.set('status', activeFilter);
  }

  const qs = params.toString();
  const url = `/api/admin/export-excel${qs ? '?' + qs : ''}`;

  try {
    const res = await authFetch(url);
    if (!res.ok) throw new Error('Excel export failed.');

    const blob = await res.blob();
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;

    const suffix = activeFilter === 'all' ? 'All' : activeFilter;
    link.download = `USHERS_Society_OpenDay2026_${suffix}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);

    showToast('Formatted Excel workbook (.xlsx) downloaded.');
  } catch (err) {
    alert(err.message || 'Failed to download Excel file.');
  }
}
