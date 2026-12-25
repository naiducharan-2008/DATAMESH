console.log('DATA MESH frontend loaded');

const DEMO_AUTH_MODE = true;
const configuredApiBase = document.querySelector('meta[name="api-base-url"]')?.content.trim();
const API_BASE = location.hostname.endsWith('github.io') ? (configuredApiBase || '/api') : '/api';
const ADMIN_VIEW_PERMISSIONS = {
  overview: 'view_dashboard',
  'user-management': 'manage_users',
  'registered-users': 'manage_users',
  'login-activity': 'view_activity',
  'upload-requests': 'manage_uploads',
  'pending-approvals': 'manage_uploads',
  'approved-files': 'manage_uploads',
  'declined-files': 'manage_uploads',
  'all-files': 'manage_storage',
  'storage-nodes': 'manage_storage',
  'storage-management': 'manage_storage',
  notifications: 'view_dashboard',
  'activity-history': 'view_activity',
  settings: 'manage_settings',
  'administrator-management': 'manage_administrators'
};
const ADMIN_PERMISSION_LABELS = {
  view_dashboard: 'View administrator dashboard',
  manage_users: 'Manage registered users',
  manage_uploads: 'Manage upload approvals and files',
  manage_storage: 'Manage storage and infrastructure',
  view_activity: 'View activity and security logs',
  manage_settings: 'Manage website settings',
  manage_administrators: 'Manage administrators in your hierarchy'
};

function isAdministrator(user = state.user) {
  return user?.role === 'admin' || user?.role === 'super_admin';
}

function hasAdminPermission(permission, user = state.user) {
  return user?.isPrimarySuperAdmin === true || (user?.role === 'admin' && user.permissions?.includes(permission));
}

const state = {
  user: null,
  demoToken: null,
  adminInviteToken: null,
  activeView: 'overview',
  fileViewMode: 'grid', // 'grid' | 'list'
  userDashboard: null,
  userUploads: [],
  sharedFiles: [],
  userNotifications: [],
  adminDashboard: null,
  administrators: [],
  adminInvitations: [],
  adminInviteLink: '',
  adminUsers: [],
  adminLoginActivity: [],
  adminRequests: [],
  adminNotifications: [],
  adminSettings: null,
  unreadCount: 0,
  filters: {
    sharedSearch: '',
    uploadSearch: '',
    userSearch: '',
    userStatus: 'all',
    loginSearch: '',
    loginType: 'all',
    reqSearch: '',
    objectSearch: '',
    objectFilter: 'all',
    notifUnreadOnly: false
  },
  socket: null,
  pollTimer: null
};

function createDemoDashboardData(user) {
  const now = new Date().toISOString();
  const nodes = [
    { id: 'node-1', name: 'Storage Node 1', status: 'healthy', capacityBytes: 107374182400, usedBytes: 0, replicaCount: 0, objects: [] },
    { id: 'node-2', name: 'Storage Node 2', status: 'healthy', capacityBytes: 107374182400, usedBytes: 0, replicaCount: 0, objects: [] },
    { id: 'node-3', name: 'Storage Node 3', status: 'healthy', capacityBytes: 107374182400, usedBytes: 0, replicaCount: 0, objects: [] },
    { id: 'node-4', name: 'Storage Node 4', status: 'healthy', capacityBytes: 107374182400, usedBytes: 0, replicaCount: 0, objects: [] }
  ];
  return {
    connected: true,
    mode: 'demo-mesh',
    overview: {
      storageCapacity: '400.0 GB',
      availableStorage: '400.0 GB',
      usedStorage: '0 B',
      storageUsagePercent: '0.0%',
      storageVolumeNode: 'Demo Cluster Aggregate',
      nodeHealth: '4 / 4',
      replicationHealth: 'Healthy',
      systemAvailability: '100%',
      storageThroughput: '1.42 MB/s'
    },
    summary: {
      totalUsers: 0,
      activeUsers: 0,
      suspendedUsers: 0,
      totalUploadedFiles: 0,
      totalStoredObjects: 0,
      pendingApprovals: 0,
      approvedFiles: 0,
      declinedFiles: 0,
      unreadNotifications: 0,
      totalStorageUsed: '0 B',
      totalStorageCapacity: '400.0 GB',
      totalStorageNodes: 4,
      healthyNodes: 4
    },
    recentRegistrations: [],
    recentLogins: [],
    nodes,
    objects: [],
    activity: [],
    settings: {
      maxUploadMb: 100,
      allowRegistration: true,
      requireApproval: true,
      replicationFactor: 3
    }
  };
}

// =========================================================================
// UTILITIES
// =========================================================================
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatDateTime(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatTimeOnly(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString();
}

function getInitials(name) {
  const parts = String(name || 'U').trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'U';
}

function getFileIcon(mimeType = '', fileName = '') {
  const mt = String(mimeType).toLowerCase();
  const ext = String(fileName).split('.').pop()?.toLowerCase() || '';
  if (mt.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return '🖼️';
  if (mt.includes('pdf') || ext === 'pdf') return '📕';
  if (mt.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv'].includes(ext)) return '🎬';
  if (mt.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'flac'].includes(ext)) return '🎵';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return '🗜️';
  if (['js', 'ts', 'py', 'html', 'css', 'json', 'xml', 'java', 'cpp'].includes(ext)) return '💻';
  if (['csv', 'xls', 'xlsx'].includes(ext)) return '📊';
  if (['doc', 'docx', 'txt', 'md', 'rtf'].includes(ext)) return '📄';
  return '📁';
}

function formatUsagePercent(percent) {
  if (percent === 0) return '0.0%';
  if (percent < 0.001) return '<0.001%';
  return `${percent.toFixed(percent < 0.1 ? 3 : 1)}%`;
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `<span>${type === 'success' ? '✔' : type === 'error' ? '✖' : '⚠'}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    setTimeout(() => toast.remove(), 250);
  }, 4200);
}

// =========================================================================
// API & SESSION HELPERS
// =========================================================================
async function apiRequest(endpoint, options = {}) {
  if (DEMO_AUTH_MODE) {
    if (endpoint === '/auth/demo-login') {
      let credentials = {};
      try { credentials = JSON.parse(options.body || '{}'); } catch {}
      const username = String(credentials.username || '');
      const password = String(credentials.password || '');
      if (!username.trim() || !password) {
        throw new Error('Enter a username and password to continue.');
      }
      if (username === 'admin@123') {
        if (password !== '123@123') {
          throw new Error('Invalid administrator password.');
        }
        return {
          success: true,
          token: `demo_${Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, '0')).join('')}`,
          user: {
            id: 'demo_admin',
            fullName: 'Demo Administrator',
            email: 'admin@local.invalid',
            username: 'admin@123',
            role: 'admin',
            permissions: [
              'view_dashboard',
              'manage_users',
              'manage_uploads',
              'manage_storage',
              'view_activity',
              'manage_settings',
              'manage_administrators'
            ],
            isPrimarySuperAdmin: false,
            status: 'active',
            isDemo: true
          }
        };
      }
      return {
        success: true,
        token: `demo_${Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, '0')).join('')}`,
        user: {
          id: 'demo_user',
          fullName: username.trim(),
          email: username.includes('@') ? username : `${username.trim()}@local.invalid`,
          username: username.trim(),
          role: 'user',
          status: 'active',
          isDemo: true
        }
      };
    }
    if (endpoint === '/auth/logout') {
      return { success: true, message: 'Demo session cleared.' };
    }
    if (endpoint === '/dashboard') {
      return createDemoDashboardData(state.user);
    }
    if (endpoint === '/admin/users') return { users: [] };
    if (endpoint === '/admin/login-activity') return { records: [] };
    if (endpoint === '/admin/requests') return { requests: [] };
    if (endpoint === '/admin/notifications') return { notifications: [], unreadCount: 0 };
    if (endpoint === '/admin/administrators') return { administrators: [], invitations: [] };
    if (endpoint === '/user/dashboard') {
      return {
        user: state.user,
        stats: {
          totalUploads: 0,
          pendingUploads: 0,
          approvedUploads: 0,
          declinedUploads: 0,
          sharedFilesCount: 0,
          unreadNotifications: 0
        },
        maxUploadMb: 100,
        requireApproval: true,
        recentUploads: [],
        notifications: []
      };
    }
    if (endpoint === '/user/uploads') return { uploads: [], stats: { total: 0, pending: 0, approved: 0, declined: 0 } };
    if (endpoint === '/user/shared-files') return { files: [] };
    if (endpoint === '/user/notifications') return { notifications: [], unreadCount: 0 };
    if (endpoint === '/admin/settings') return { settings: createDemoDashboardData(state.user).settings };
    if (endpoint === '/health') return { status: 'ok', demo: true };
    if (endpoint.startsWith('/notifications')) return { notifications: [], unreadCount: 0 };
    if (options.method === 'POST' || options.method === 'PATCH' || options.method === 'DELETE') {
      return { success: true, message: 'Demo action completed locally.', nodes: createDemoDashboardData(state.user).nodes };
    }
  }

  const headers = new Headers(options.headers || {});
  if (DEMO_AUTH_MODE && state.demoToken) {
    headers.set('Authorization', `Bearer ${state.demoToken}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type') && options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
    credentials: DEMO_AUTH_MODE ? 'omit' : 'include'
  });

  if (response.status === 401 && !endpoint.startsWith('/auth/login') && !endpoint.startsWith('/auth/admin/login') && !endpoint.startsWith('/auth/demo-login') && !endpoint.startsWith('/auth/register')) {
    clearSession();
    showAuthScreen('login', 'Your session expired. Please log in again.', 'error');
    throw new Error('Session expired');
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || `Request failed (${response.status})`);
  }
  return result;
}

async function fetchAuthenticatedBlob(endpoint) {
  const headers = new Headers();
  if (DEMO_AUTH_MODE && state.demoToken) {
    headers.set('Authorization', `Bearer ${state.demoToken}`);
  }
  const response = await fetch(`${API_BASE}${endpoint}`, {
    method: 'GET',
    headers,
    credentials: DEMO_AUTH_MODE ? 'omit' : 'include'
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Download failed (${response.status})`);
  }
  return {
    blob: await response.blob(),
    contentType: response.headers.get('Content-Type') || 'application/octet-stream'
  };
}

async function downloadFile(endpoint, fallbackName) {
  try {
    showToast(`Preparing "${fallbackName}"...`, 'warning');
    const { blob } = await fetchAuthenticatedBlob(endpoint);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackName || 'download';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showToast(`Downloaded "${fallbackName}"`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function uploadFileWithProgress(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/objects/upload`, true);
    xhr.withCredentials = !DEMO_AUTH_MODE;
    if (DEMO_AUTH_MODE && state.demoToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${state.demoToken}`);
    }

    xhr.upload.addEventListener('progress', e => {
      if (e.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((e.loaded / e.total) * 100), e.loaded, e.total);
      }
    });

    xhr.addEventListener('load', () => {
      let parsed = {};
      try { parsed = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(parsed);
      } else {
        reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
      }
    });

    xhr.addEventListener('error', () => reject(new Error('Network error during upload')));
    xhr.addEventListener('abort', () => reject(new Error('Upload cancelled')));

    const formData = new FormData();
    formData.append('file', file);
    xhr.send(formData);
  });
}

// =========================================================================
// MODAL SYSTEM (Zero browser confirm/alert/prompt)
// =========================================================================
const modalOverlay = document.getElementById('modal-overlay');
const modalTitle = document.getElementById('modal-title');
const modalBody = document.getElementById('modal-body');
const modalFooter = document.getElementById('modal-footer');
const modalCloseBtn = document.getElementById('modal-close-btn');

let modalCleanup = null;

function openModal({ title, bodyHtml, footerButtons = [], onClose = null }) {
  closeModal();
  modalTitle.textContent = title || 'Dialog';
  modalBody.innerHTML = bodyHtml || '';
  modalFooter.innerHTML = '';

  for (const btn of footerButtons) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `button ${btn.className || 'button-muted'} btn-sm`;
    el.textContent = btn.label;
    el.addEventListener('click', () => btn.onClick?.(el));
    modalFooter.appendChild(el);
  }

  modalCleanup = onClose;
  modalOverlay.hidden = false;
}

function closeModal() {
  if (typeof modalCleanup === 'function') {
    try { modalCleanup(); } catch {}
    modalCleanup = null;
  }
  modalOverlay.hidden = true;
  modalBody.innerHTML = '';
  modalFooter.innerHTML = '';
}

modalCloseBtn?.addEventListener('click', closeModal);
modalOverlay?.addEventListener('click', e => {
  if (e.target === modalOverlay) closeModal();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !modalOverlay.hidden) closeModal();
});

function showConfirmModal({ title, message, confirmLabel = 'Confirm', confirmClass = 'button-danger', onConfirm }) {
  openModal({
    title,
    bodyHtml: `<p style="margin:0;color:#cbd5e1;font-size:13.5px;line-height:1.6;">${escapeHtml(message)}</p>`,
    footerButtons: [
      { label: 'Cancel', className: 'button-muted', onClick: closeModal },
      {
        label: confirmLabel,
        className: confirmClass,
        onClick: async btn => {
          btn.disabled = true;
          try {
            await onConfirm();
            closeModal();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
          }
        }
      }
    ]
  });
}

function showDeclineModal(request) {
  openModal({
    title: 'Decline Upload Request',
    bodyHtml: `
      <p style="margin:0;color:#cbd5e1;font-size:13px;">
        You are declining <strong>${escapeHtml(request.originalName)}</strong> uploaded by <strong>${escapeHtml(request.uploaderName)}</strong>.
        The file will NOT be published to Shared Files.
      </p>
      <label class="field">
        <span>Reason for declining (optional, shown to uploader)</span>
        <textarea id="decline-reason-input" rows="3" placeholder="e.g., Unsupported file format, duplicate document, or violates policy..."></textarea>
      </label>
    `,
    footerButtons: [
      { label: 'Cancel', className: 'button-muted', onClick: closeModal },
      {
        label: 'Decline File',
        className: 'button-danger',
        onClick: async btn => {
          btn.disabled = true;
          const reason = document.getElementById('decline-reason-input')?.value.trim() || '';
          try {
            const res = await apiRequest(`/admin/requests/${encodeURIComponent(request.id)}/decline`, {
              method: 'POST',
              body: JSON.stringify({ reason })
            });
            showToast(res.message || 'Upload declined.', 'warning');
            closeModal();
            await refreshCurrentRoleData();
            renderCurrentView();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
          }
        }
      }
    ]
  });
}

async function showRequestDetailsModal(request, showPreview = false) {
  const bodyHtml = `
    <div class="detail-kv-grid">
      <div class="detail-kv"><span>Request ID</span><strong class="mono">${escapeHtml(request.id)}</strong></div>
      <div class="detail-kv"><span>Status</span><strong><span class="approval-badge ${escapeHtml(request.status)}">${escapeHtml(request.status.toUpperCase())}</span></strong></div>
      <div class="detail-kv"><span>File Name</span><strong>${escapeHtml(request.originalName)}</strong></div>
      <div class="detail-kv"><span>File Type</span><strong>${escapeHtml(request.mimeType || 'application/octet-stream')}</strong></div>
      <div class="detail-kv"><span>File Size</span><strong>${escapeHtml(request.size)} (${request.sizeBytes} B)</strong></div>
      <div class="detail-kv"><span>Uploaded At</span><strong>${formatDateTime(request.uploadedAt)}</strong></div>
      <div class="detail-kv"><span>Uploader Name</span><strong>${escapeHtml(request.uploaderName)}</strong></div>
      <div class="detail-kv"><span>Uploader Email</span><strong>${escapeHtml(request.uploaderEmail)}</strong></div>
      <div class="detail-kv"><span>Uploader ID</span><strong class="mono">${escapeHtml(request.uploaderId)}</strong></div>
      <div class="detail-kv"><span>SHA-256</span><strong class="mono">${escapeHtml((request.sha256 || '').slice(0, 24))}…</strong></div>
    </div>
    ${request.declineReason ? `<div class="decline-reason-box"><strong>Decline Reason:</strong> ${escapeHtml(request.declineReason)}</div>` : ''}
    ${request.reviewedAt ? `<p style="margin:0;font-size:12px;color:#94a3b8;">Reviewed by <strong>${escapeHtml(request.reviewedByName || 'Administrator')}</strong> on ${formatDateTime(request.reviewedAt)}.</p>` : ''}
    <div id="modal-preview-container"></div>
  `;

  let previewUrl = null;
  const footerButtons = [
    {
      label: 'Download',
      className: 'button-secondary',
      onClick: () => downloadFile(`/admin/requests/${encodeURIComponent(request.id)}/download`, request.originalName)
    }
  ];

  if (request.status === 'pending' || request.status === 'declined') {
    footerButtons.push({
      label: '✔ Accept & Publish',
      className: 'button-success',
      onClick: async btn => {
        btn.disabled = true;
        try {
          const res = await apiRequest(`/admin/requests/${encodeURIComponent(request.id)}/approve`, { method: 'POST' });
          showToast(res.message, 'success');
          closeModal();
          await refreshCurrentRoleData();
          renderCurrentView();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      }
    });
  }
  if (request.status === 'pending') {
    footerButtons.push({
      label: '✖ Decline',
      className: 'button-danger',
      onClick: () => {
        closeModal();
        showDeclineModal(request);
      }
    });
  }
  footerButtons.push({ label: 'Close', className: 'button-muted', onClick: closeModal });

  openModal({
    title: showPreview ? `Preview — ${request.originalName}` : `Upload Request Details`,
    bodyHtml,
    footerButtons,
    onClose: () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    }
  });

  if (showPreview) {
    const container = document.getElementById('modal-preview-container');
    if (container) {
      container.innerHTML = `<div class="preview-frame" style="padding:20px;text-align:center;color:#94a3b8;">Loading preview...</div>`;
      try {
        const { blob, contentType } = await fetchAuthenticatedBlob(`/admin/requests/${encodeURIComponent(request.id)}/preview`);
        previewUrl = URL.createObjectURL(blob);
        if (contentType.startsWith('image/') && !contentType.includes('svg')) {
          container.innerHTML = `<div class="preview-frame"><img src="${previewUrl}" alt="${escapeHtml(request.originalName)}"></div>`;
        } else if (contentType.includes('pdf')) {
          container.innerHTML = `<div class="preview-frame"><iframe src="${previewUrl}" title="${escapeHtml(request.originalName)}"></iframe></div>`;
        } else if (contentType.startsWith('text/') || contentType.includes('json') || contentType.includes('xml') || contentType.includes('javascript') || request.isPreviewable) {
          const text = await blob.text();
          const clipped = text.length > 20000 ? `${text.slice(0, 20000)}\n\n... (preview truncated)` : text;
          container.innerHTML = `<div class="preview-frame"><pre>${escapeHtml(clipped)}</pre></div>`;
        } else {
          container.innerHTML = `<div class="preview-frame" style="padding:24px;text-align:center;color:#94a3b8;">Inline preview is not supported for <strong>${escapeHtml(contentType)}</strong>. Use the Download button to inspect this file.</div>`;
        }
      } catch (err) {
        container.innerHTML = `<div class="preview-frame" style="padding:20px;color:#fca5a5;">Preview unavailable: ${escapeHtml(err.message)}</div>`;
      }
    }
  }
}

async function showUserDetailsModal(userId) {
  try {
    const data = await apiRequest(`/admin/users/${encodeURIComponent(userId)}`);
    const { user, uploads, loginHistory } = data;
    openModal({
      title: `User Record — ${user.fullName}`,
      bodyHtml: `
        <div class="detail-kv-grid">
          <div class="detail-kv"><span>User ID</span><strong class="mono">${escapeHtml(user.id)}</strong></div>
          <div class="detail-kv"><span>Full Name</span><strong>${escapeHtml(user.fullName)}</strong></div>
          <div class="detail-kv"><span>Email</span><strong>${escapeHtml(user.email)}</strong></div>
          <div class="detail-kv"><span>Role</span><strong>${escapeHtml(user.role.toUpperCase())}</strong></div>
          <div class="detail-kv"><span>Status</span><strong><span class="approval-badge ${escapeHtml(user.status)}">${escapeHtml(user.status.toUpperCase())}</span></strong></div>
          <div class="detail-kv"><span>Registered</span><strong>${formatDateTime(user.createdAt)}</strong></div>
          <div class="detail-kv"><span>Last Login</span><strong>${formatDateTime(user.lastLoginAt)}</strong></div>
          <div class="detail-kv"><span>Uploads (T / A / P / D)</span><strong>${user.totalUploads} / ${user.approvedUploads} / ${user.pendingUploads} / ${user.declinedUploads}</strong></div>
        </div>
        <div>
          <h4 style="margin:6px 0 8px;font-size:13px;">Uploaded Files (${uploads.length})</h4>
          ${uploads.length ? `
            <div class="table-scroll">
              <table class="modern-table">
                <thead><tr><th>File</th><th>Size</th><th>Status</th><th>Date</th></tr></thead>
                <tbody>
                  ${uploads.map(u => `
                    <tr>
                      <td>${escapeHtml(u.originalName)}</td>
                      <td>${escapeHtml(u.size)}</td>
                      <td><span class="approval-badge ${escapeHtml(u.status)}">${escapeHtml(u.status)}</span></td>
                      <td>${formatDateTime(u.uploadedAt)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : `<p style="margin:0;color:#94a3b8;font-size:12.5px;">No files uploaded by this user yet.</p>`}
        </div>
        <div>
          <h4 style="margin:6px 0 8px;font-size:13px;">Recent Activity (${loginHistory.length})</h4>
          ${loginHistory.length ? `
            <div class="table-scroll">
              <table class="modern-table">
                <thead><tr><th>Event</th><th>Time</th><th>IP</th></tr></thead>
                <tbody>
                  ${loginHistory.slice(0, 10).map(l => `
                    <tr>
                      <td>${escapeHtml(l.eventType)}</td>
                      <td>${formatDateTime(l.createdAt)}</td>
                      <td class="mono">${escapeHtml(l.ip)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : `<p style="margin:0;color:#94a3b8;font-size:12.5px;">No login records yet.</p>`}
        </div>
      `,
      footerButtons: [
        {
          label: user.status === 'active' ? 'Suspend Account' : 'Activate Account',
          className: user.status === 'active' ? 'button-warning' : 'button-success',
          onClick: () => {
            const nextStatus = user.status === 'active' ? 'suspended' : 'active';
            closeModal();
            confirmToggleUserStatus(user, nextStatus);
          }
        },
        { label: 'Close', className: 'button-muted', onClick: closeModal }
      ]
    });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function confirmToggleUserStatus(user, nextStatus) {
  showConfirmModal({
    title: nextStatus === 'suspended' ? 'Suspend User Account' : 'Activate User Account',
    message: nextStatus === 'suspended'
      ? `Are you sure you want to suspend "${user.fullName}" (${user.email})? They will be logged out immediately.`
      : `Restore dashboard access for "${user.fullName}" (${user.email})?`,
    confirmLabel: nextStatus === 'suspended' ? 'Suspend User' : 'Activate User',
    confirmClass: nextStatus === 'suspended' ? 'button-warning' : 'button-success',
    onConfirm: async () => {
      await apiRequest(`/admin/users/${encodeURIComponent(user.id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus })
      });
      showToast(`${user.fullName} is now ${nextStatus.toUpperCase()}.`, 'success');
      await refreshCurrentRoleData();
      renderCurrentView();
    }
  });
}

// =========================================================================
// AUTH SCREEN
// =========================================================================
const bootScreen = document.getElementById('boot-screen');
const authScreen = document.getElementById('auth-screen');
const appShell = document.getElementById('app-shell');
const authAlert = document.getElementById('auth-alert');
const loginForm = document.getElementById('login-form');
const registerForm = document.getElementById('register-form');
const adminLoginForm = document.getElementById('admin-login-form');
const adminInviteForm = document.getElementById('admin-invite-form');

function setAuthAlert(message = '', type = 'error') {
  if (!authAlert) return;
  if (!message) {
    authAlert.hidden = true;
    authAlert.textContent = '';
    return;
  }
  authAlert.hidden = false;
  authAlert.className = `auth-alert ${type}`;
  authAlert.textContent = message;
}

function switchAuthTab(tabName, alertMessage = '', alertType = 'error') {
  document.querySelectorAll('.auth-tabs .auth-tab').forEach(btn => {
    const active = btn.dataset.authTab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  loginForm.hidden = tabName !== 'login';
  if (registerForm) registerForm.hidden = tabName !== 'register';
  adminLoginForm.hidden = tabName !== 'admin';
  adminInviteForm.hidden = tabName !== 'invite';
  setAuthAlert(alertMessage, alertType);
}

function showAuthScreen(tab = 'login', message = '', type = 'error') {
  bootScreen.hidden = true;
  appShell.hidden = true;
  authScreen.hidden = false;
  switchAuthTab(tab, message, type);
}

function clearSession() {
  state.user = null;
  state.demoToken = null;
  state.userDashboard = null;
  state.adminDashboard = null;
  state.administrators = [];
  state.adminInvitations = [];
  state.userUploads = [];
  state.sharedFiles = [];
  state.adminRequests = [];
  state.adminUsers = [];
  state.adminNotifications = [];
  state.userNotifications = [];
  state.unreadCount = 0;
  if (state.socket) {
    try { state.socket.close(); } catch {}
    state.socket = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function resetDemoAuthentication() {
  clearSession();
  loginForm?.reset();
  adminLoginForm?.reset();
  showAuthScreen('login');
}

if (DEMO_AUTH_MODE) {
  window.addEventListener('pageshow', resetDemoAuthentication);
}

document.querySelectorAll('[data-auth-tab]').forEach(btn => {
  btn.addEventListener('click', () => switchAuthTab(btn.dataset.authTab));
});

document.querySelectorAll('[data-toggle-pwd]').forEach(btn => {
  btn.addEventListener('click', () => {
    const input = document.getElementById(btn.dataset.togglePwd);
    if (!input) return;
    const isPwd = input.type === 'password';
    input.type = isPwd ? 'text' : 'password';
    btn.textContent = isPwd ? 'Hide' : 'Show';
  });
});

loginForm?.addEventListener('submit', async e => {
  e.preventDefault();
  setAuthAlert('');
  const username = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;
  if (!username.trim() || !password) {
    return setAuthAlert('Please enter a username and password.', 'error');
  }

  const btn = document.getElementById('login-submit-btn');
  btn.disabled = true;
  btn.textContent = 'Starting demo session...';
  try {
    const res = await apiRequest('/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    state.demoToken = res.token;
    state.user = res.user;
    state.activeView = 'overview';
    loginForm.reset();
    showToast(`Welcome, ${res.user.fullName}!`, 'success');
    await enterDashboard();
  } catch (err) {
    document.getElementById('login-password').value = '';
    setAuthAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Continue to User Dashboard';
  }
});

registerForm?.addEventListener('submit', async e => {
  e.preventDefault();
  setAuthAlert('');
  const fullName = document.getElementById('register-name').value.trim();
  const email = document.getElementById('register-email').value.trim();
  const password = document.getElementById('register-password').value;
  const confirmPassword = document.getElementById('register-confirm').value;

  if (!fullName || !email || !password || !confirmPassword) {
    return setAuthAlert('All fields are required to create an account.', 'error');
  }
  if (password.length < 6) {
    return setAuthAlert('Password must be at least 6 characters long.', 'error');
  }
  if (password !== confirmPassword) {
    return setAuthAlert('Password and confirm password do not match.', 'error');
  }

  const btn = document.getElementById('register-submit-btn');
  btn.disabled = true;
  btn.textContent = 'Creating account...';
  try {
    const res = await apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ fullName, email, password, confirmPassword })
    });
    state.user = res.user;
    state.activeView = 'overview';
    registerForm.reset();
    showToast(`Welcome to DATA MESH, ${res.user.fullName}!`, 'success');
    await enterDashboard();
  } catch (err) {
    setAuthAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create Account';
  }
});

adminLoginForm?.addEventListener('submit', async e => {
  e.preventDefault();
  setAuthAlert('');
  const username = document.getElementById('admin-username').value;
  const password = document.getElementById('admin-password').value;
  if (!username || !password) {
    return setAuthAlert('Administrator username and password are required.', 'error');
  }

  const btn = document.getElementById('admin-submit-btn');
  btn.disabled = true;
  btn.textContent = 'Verifying administrator...';
  try {
    const res = await apiRequest('/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    state.demoToken = res.token;
    state.user = res.user;
    state.activeView = 'overview';
    adminLoginForm.reset();
    showToast('Signed in to Administrator Dashboard.', 'success');
    await enterDashboard();
  } catch (err) {
    document.getElementById('admin-password').value = '';
    setAuthAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In to Admin Dashboard';
  }
});

adminInviteForm?.addEventListener('submit', async e => {
  e.preventDefault();
  setAuthAlert('');
  const fullName = document.getElementById('admin-invite-name').value.trim();
  const password = document.getElementById('admin-invite-password').value;
  const confirmPassword = document.getElementById('admin-invite-confirm').value;
  if (!state.adminInviteToken) return setAuthAlert('This invitation link is missing or invalid.', 'error');
  if (password.length < 12) return setAuthAlert('Administrator passwords must be at least 12 characters long.', 'error');
  if (password !== confirmPassword) return setAuthAlert('Password and confirmation do not match.', 'error');

  const btn = document.getElementById('admin-invite-submit');
  btn.disabled = true;
  btn.textContent = 'Activating account...';
  try {
    const result = await apiRequest('/auth/admin/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token: state.adminInviteToken, fullName, password })
    });
    state.adminInviteToken = null;
    history.replaceState(null, '', location.pathname);
    adminInviteForm.reset();
    switchAuthTab('admin', result.message || 'Administrator account activated. Sign in to continue.', 'success');
  } catch (err) {
    setAuthAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Activate Administrator Account';
  }
});

async function handleLogout() {
  let logoutMessage = 'Demo session cleared.';
  try {
    await apiRequest('/auth/logout', { method: 'POST' });
  } catch (err) {
    logoutMessage = `Local demo session cleared. ${err.message}`;
  }
  clearSession();
  closeModal();
  closeMobileSidebar();
  showAuthScreen('login', logoutMessage, 'success');
}

// =========================================================================
// NAVIGATION DEFINITIONS
// =========================================================================
function getUserNavItems() {
  const pending = state.userDashboard?.stats?.pendingUploads || 0;
  const unread = state.unreadCount || 0;
  return [
    { id: 'overview', icon: '◫', label: 'Overview' },
    { id: 'shared-files', icon: '🗂', label: 'Shared Files' },
    { id: 'upload', icon: '↑', label: 'Upload File' },
    { id: 'my-uploads', icon: '▤', label: 'My Uploads' },
    { id: 'pending', icon: '◷', label: 'Pending Approval', badge: pending || null },
    { id: 'approved', icon: '✔', label: 'Approved Uploads' },
    { id: 'declined', icon: '✖', label: 'Declined Uploads' },
    { id: 'notifications', icon: '🔔', label: 'Notifications', badge: unread || null, badgeDanger: true },
    { id: 'profile', icon: '👤', label: 'Profile' }
  ];
}

function getAdminNavItems() {
  const pending = state.adminDashboard?.summary?.pendingApprovals || 0;
  const unread = state.unreadCount || 0;
  const items = [
    { divider: 'Overview' },
    { id: 'overview', icon: '◫', label: 'Overview' },
    { divider: 'Users' },
    { id: 'user-management', icon: '👥', label: 'User Management' },
    { id: 'registered-users', icon: '▤', label: 'Registered Users' },
    { id: 'login-activity', icon: '🔑', label: 'Login Activity' },
    { divider: 'Approvals & Files' },
    { id: 'upload-requests', icon: '📥', label: 'Upload Requests', badge: pending || null },
    { id: 'pending-approvals', icon: '◷', label: 'Pending Approvals', badge: pending || null },
    { id: 'approved-files', icon: '✔', label: 'Approved Files' },
    { id: 'declined-files', icon: '✖', label: 'Declined Files' },
    { id: 'all-files', icon: '🗂', label: 'All Files' },
    { divider: 'Infrastructure' },
    { id: 'storage-nodes', icon: '▦', label: 'Storage Nodes' },
    { id: 'storage-management', icon: '◇', label: 'Storage Management' },
    { divider: 'System' },
    { id: 'notifications', icon: '🔔', label: 'Notifications', badge: unread || null, badgeDanger: true },
    { id: 'activity-history', icon: '≡', label: 'Activity History' },
    { id: 'settings', icon: '⚙', label: 'Settings' }
  ];
  if (hasAdminPermission('manage_administrators')) {
    items.splice(items.length - 1, 0, { divider: 'Administration' });
    items.splice(items.length - 1, 0, { id: 'administrator-management', icon: '🛡', label: 'Manage Administrators' });
  }
  return items.filter(item => item.divider || hasAdminPermission(ADMIN_VIEW_PERMISSIONS[item.id]));
}

function renderSidebar() {
  const nav = document.getElementById('sidebar-nav');
  const isAdmin = isAdministrator();
  const items = isAdmin ? getAdminNavItems() : getUserNavItems();

  document.getElementById('sidebar-role-label').textContent = isAdmin ? (state.user.role === 'super_admin' ? 'SUPER ADMIN CONTROL' : 'ADMIN CONTROL PANEL') : 'USER WORKSPACE';
  document.getElementById('sidebar-note-title').textContent = isAdmin ? 'Administrator Control' : 'Private Upload System';
  document.getElementById('sidebar-note-copy').textContent = isAdmin
    ? state.user.role === 'super_admin'
      ? 'Super Admin access to platform controls and administrator accounts.'
      : 'Administrator access is limited to the permissions assigned to this account.'
    : 'Uploads stay private until approved by the administrator.';

  const initials = getInitials(state.user?.fullName);
  document.getElementById('sidebar-avatar').textContent = initials;
  document.getElementById('topbar-avatar').textContent = initials;
  document.getElementById('sidebar-user-name').textContent = state.user?.fullName || 'User';
  document.getElementById('sidebar-user-role').textContent = isAdmin
    ? state.user.role === 'super_admin' ? 'Super Administrator' : 'Administrator'
    : 'Regular User';
  document.getElementById('breadcrumb-root').textContent = isAdmin ? 'Admin Console' : 'Workspace';
  document.getElementById('quick-repair-btn').hidden = !hasAdminPermission('manage_storage');
  const notificationWrapper = document.querySelector('.notif-wrapper');
  if (notificationWrapper) notificationWrapper.hidden = isAdmin && !hasAdminPermission('view_dashboard');

  const badge = document.getElementById('notif-badge');
  if (state.unreadCount > 0) {
    badge.hidden = false;
    badge.textContent = state.unreadCount > 99 ? '99+' : String(state.unreadCount);
  } else {
    badge.hidden = true;
  }

  nav.innerHTML = items.map(item => {
    if (item.divider) {
      return `<div class="nav-section-divider">${escapeHtml(item.divider)}</div>`;
    }
    const active = state.activeView === item.id;
    return `
      <button type="button" class="side-link ${active ? 'active' : ''}" data-view="${escapeHtml(item.id)}" aria-current="${active ? 'page' : 'false'}">
        <span class="nav-icon" aria-hidden="true">${item.icon}</span>
        <span>${escapeHtml(item.label)}</span>
        ${item.badge ? `<span class="nav-badge ${item.badgeDanger ? 'danger' : ''}">${item.badge}</span>` : ''}
      </button>
    `;
  }).join('') + `
    <button type="button" class="side-link nav-logout" id="sidebar-nav-logout">
      <span class="nav-icon" aria-hidden="true">↪</span>
      <span>Logout</span>
    </button>
  `;

  nav.querySelectorAll('[data-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeView = btn.dataset.view;
      closeMobileSidebar();
      renderSidebar();
      renderCurrentView();
    });
  });

  document.getElementById('sidebar-nav-logout')?.addEventListener('click', handleLogout);
  updateTopbarStatus();
}

function updateTopbarStatus() {
  const statusBadge = document.getElementById('topbar-status-badge');
  const footerStatus = document.getElementById('footer-status');
  if (!statusBadge) return;

  if (isAdministrator() && state.adminDashboard) {
    const nodes = state.adminDashboard.nodes || [];
    const healthy = nodes.filter(n => n.status === 'healthy').length;
    const total = nodes.length || 4;
    const color = healthy === total ? '#10b981' : healthy >= 2 ? '#f59e0b' : '#ef4444';
    const label = healthy === total ? 'Cluster Healthy' : healthy >= 2 ? 'Cluster Degraded' : 'Quorum Lost';
    statusBadge.innerHTML = `<i aria-hidden="true" style="background:${color};"></i> ${label} (${healthy}/${total})`;
    if (footerStatus) footerStatus.innerHTML = `<i style="background:${color};"></i> ${label}`;
  } else {
    statusBadge.innerHTML = `<i aria-hidden="true" style="background:#10b981;"></i> ${DEMO_AUTH_MODE ? 'Demo Session' : 'Secure Session'}`;
    if (footerStatus) footerStatus.innerHTML = `<i style="background:#10b981;"></i> ${isAdministrator() ? 'Demo administrator session active' : `Demo user: ${escapeHtml(state.user.username || state.user.fullName)}`}`;
  }
}

// =========================================================================
// NOTIFICATION DROPDOWN
// =========================================================================
const notifBellBtn = document.getElementById('notif-bell-btn');
const notifDropdown = document.getElementById('notif-dropdown');
const notifDropdownList = document.getElementById('notif-dropdown-list');

notifBellBtn?.addEventListener('click', e => {
  e.stopPropagation();
  const isOpen = !notifDropdown.hidden;
  notifDropdown.hidden = isOpen;
  notifBellBtn.setAttribute('aria-expanded', String(!isOpen));
  if (!isOpen) renderNotifDropdown();
});

document.addEventListener('click', e => {
  if (!notifDropdown.hidden && !notifDropdown.contains(e.target) && e.target !== notifBellBtn) {
    notifDropdown.hidden = true;
    notifBellBtn.setAttribute('aria-expanded', 'false');
  }
});

document.getElementById('notif-mark-all-btn')?.addEventListener('click', async () => {
  try {
    await apiRequest('/notifications/read-all', { method: 'POST' });
    await refreshCurrentRoleData();
    renderNotifDropdown();
    renderSidebar();
    if (state.activeView === 'notifications') renderCurrentView();
    showToast('All notifications marked as read.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('notif-view-all-btn')?.addEventListener('click', () => {
  notifDropdown.hidden = true;
  state.activeView = 'notifications';
  renderSidebar();
  renderCurrentView();
});

function renderNotifDropdown() {
  const list = isAdministrator() ? state.adminNotifications : state.userNotifications;
  const recent = (list || []).slice(0, 6);
  if (!recent.length) {
    notifDropdownList.innerHTML = `<div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px;">No notifications yet.</div>`;
    return;
  }

  notifDropdownList.innerHTML = recent.map(n => {
    const req = isAdministrator() && n.relatedRequestId
      ? state.adminRequests.find(r => r.id === n.relatedRequestId)
      : null;
    return `
      <div class="notif-mini-item ${n.isRead ? '' : 'unread'}">
        <strong>${escapeHtml(n.title)}</strong>
        <p>${escapeHtml(n.message)}</p>
        <small>${formatDateTime(n.createdAt)}</small>
        ${req && req.status === 'pending' ? `
          <div style="display:flex;gap:6px;margin-top:4px;">
            <button type="button" class="button button-success btn-sm" data-quick-approve="${escapeHtml(req.id)}" style="min-height:26px;font-size:10.5px;">Accept</button>
            <button type="button" class="button button-danger btn-sm" data-quick-decline="${escapeHtml(req.id)}" style="min-height:26px;font-size:10.5px;">Decline</button>
          </div>
        ` : ''}
      </div>
    `;
  }).join('');

  notifDropdownList.querySelectorAll('[data-quick-approve]').forEach(btn => {
    btn.addEventListener('click', () => approveRequestById(btn.dataset.quickApprove, btn));
  });
  notifDropdownList.querySelectorAll('[data-quick-decline]').forEach(btn => {
    btn.addEventListener('click', () => {
      const req = state.adminRequests.find(r => r.id === btn.dataset.quickDecline);
      if (req) {
        notifDropdown.hidden = true;
        showDeclineModal(req);
      }
    });
  });
}

// =========================================================================
// DATA LOADING & REALTIME WEBSOCKET
// =========================================================================
async function refreshCurrentRoleData() {
  if (!state.user) return;
  if (isAdministrator()) {
    const [dash, usersRes, loginsRes, reqRes, notifRes, adminsRes] = await Promise.all([
      hasAdminPermission('view_dashboard') ? apiRequest('/dashboard') : null,
      hasAdminPermission('manage_users') ? apiRequest('/admin/users') : null,
      hasAdminPermission('view_activity') ? apiRequest('/admin/login-activity') : null,
      hasAdminPermission('manage_uploads') ? apiRequest('/admin/requests') : null,
      hasAdminPermission('view_dashboard') ? apiRequest('/admin/notifications') : null,
      hasAdminPermission('manage_administrators') ? apiRequest('/admin/administrators') : null
    ]);
    state.adminDashboard = dash || null;
    state.adminSettings = dash?.settings || state.adminSettings;
    state.adminUsers = usersRes?.users || [];
    state.adminLoginActivity = loginsRes?.records || [];
    state.adminRequests = reqRes?.requests || [];
    state.adminNotifications = notifRes?.notifications || [];
    state.administrators = adminsRes?.administrators || [];
    state.adminInvitations = adminsRes?.invitations || [];
    state.unreadCount = notifRes?.unreadCount || 0;
  } else {
    const [dash, uploadsRes, sharedRes, notifRes] = await Promise.all([
      apiRequest('/user/dashboard'),
      apiRequest('/user/uploads'),
      apiRequest('/user/shared-files'),
      apiRequest('/user/notifications')
    ]);
    state.userDashboard = dash;
    state.user = dash.user || state.user;
    state.userUploads = uploadsRes.uploads || [];
    state.sharedFiles = sharedRes.files || [];
    state.userNotifications = notifRes.notifications || [];
    state.unreadCount = notifRes.unreadCount || 0;
  }
  renderSidebar();
}

function connectWebSocket() {
  if (state.socket) {
    try { state.socket.close(); } catch {}
    state.socket = null;
  }
  if (typeof WebSocket === 'undefined' || !state.user) return;

  try {
    const wsUrl = new URL('/ws', new URL(API_BASE, location.href));
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    if (DEMO_AUTH_MODE && state.demoToken) {
      wsUrl.searchParams.set('token', state.demoToken);
    }
    const socket = new WebSocket(wsUrl.href);
    state.socket = socket;

    socket.addEventListener('message', async event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'dashboard.updated' && isAdministrator()) {
          await refreshCurrentRoleData();
          if (!isUserTypingInDashboard()) renderCurrentView();
        } else if (msg.type === 'user.refresh' && state.user?.role === 'user') {
          await refreshCurrentRoleData();
          if (!isUserTypingInDashboard()) renderCurrentView();
        }
      } catch {}
    });
  } catch {}
}

function isUserTypingInDashboard() {
  const el = document.activeElement;
  if (!el) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && document.getElementById('dashboard-main')?.contains(el);
}

async function enterDashboard() {
  bootScreen.hidden = true;
  authScreen.hidden = true;
  appShell.hidden = false;

  await refreshCurrentRoleData();
  renderCurrentView();
  connectWebSocket();

  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    if (document.visibilityState === 'visible' && state.user) {
      try {
        await refreshCurrentRoleData();
        if (!isUserTypingInDashboard()) renderCurrentView();
      } catch {}
    }
  }, 15000);
}

async function approveRequestById(requestId, btn = null) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Approving...';
  }
  try {
    const res = await apiRequest(`/admin/requests/${encodeURIComponent(requestId)}/approve`, { method: 'POST' });
    showToast(res.message || 'File approved and published!', 'success');
    await refreshCurrentRoleData();
    renderNotifDropdown();
    renderCurrentView();
  } catch (err) {
    showToast(err.message, 'error');
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Accept';
    }
  }
}

// =========================================================================
// MAIN VIEW ROUTER
// =========================================================================
function renderCurrentView() {
  const main = document.getElementById('dashboard-main');
  const breadcrumb = document.getElementById('breadcrumb-current');
  if (!main || !state.user) return;

  if (isAdministrator()) {
    const requiredPermission = ADMIN_VIEW_PERMISSIONS[state.activeView];
    if (requiredPermission && !hasAdminPermission(requiredPermission)) {
      state.activeView = 'overview';
    }
    if (state.activeView === 'administrator-management' && !hasAdminPermission('manage_administrators')) {
      state.activeView = 'overview';
    }
    const labelMap = {
      'overview': 'Overview',
      'user-management': 'User Management',
      'registered-users': 'Registered Users',
      'login-activity': 'Login Activity',
      'upload-requests': 'Upload Requests',
      'pending-approvals': 'Pending Approvals',
      'approved-files': 'Approved Files',
      'declined-files': 'Declined Files',
      'all-files': 'All Files',
      'storage-nodes': 'Storage Nodes',
      'storage-management': 'Storage Management',
      'notifications': 'Notifications',
      'activity-history': 'Activity History',
      'settings': 'Settings',
      'administrator-management': 'Manage Administrators'
    };
    breadcrumb.textContent = labelMap[state.activeView] || 'Overview';
    renderAdminView(main, state.activeView);
  } else {
    const labelMap = {
      'overview': 'Overview',
      'shared-files': 'Shared Files',
      'upload': 'Upload File',
      'my-uploads': 'My Uploads',
      'pending': 'Pending Approval',
      'approved': 'Approved Uploads',
      'declined': 'Declined Uploads',
      'notifications': 'Notifications',
      'profile': 'Profile'
    };
    breadcrumb.textContent = labelMap[state.activeView] || 'Overview';
    renderUserView(main, state.activeView);
  }
}

// =========================================================================
// REGULAR USER DASHBOARD VIEWS
// =========================================================================
function renderUserView(main, view) {
  switch (view) {
    case 'shared-files': return renderUserSharedFiles(main);
    case 'upload': return renderUserUploadView(main);
    case 'my-uploads': return renderUserUploadsList(main, 'all', 'My Uploads', 'Track every file you have submitted and its administrator approval status.');
    case 'pending': return renderUserUploadsList(main, 'pending', 'Pending Approval', 'Files awaiting administrator review. These remain private until accepted.');
    case 'approved': return renderUserUploadsList(main, 'approved', 'Approved Uploads', 'Your files that have been approved and published to Shared Files.');
    case 'declined': return renderUserUploadsList(main, 'declined', 'Declined Uploads', 'Files declined by the administrator. Review the reason and submit a new upload anytime.');
    case 'notifications': return renderNotificationsView(main);
    case 'profile': return renderUserProfile(main);
    default: return renderUserOverview(main);
  }
}

function renderUserOverview(main) {
  const stats = state.userDashboard?.stats || { totalUploads: 0, pendingUploads: 0, approvedUploads: 0, declinedUploads: 0, sharedFilesCount: 0 };
  const recentUploads = (state.userUploads || []).slice(0, 5);
  const sharedPreview = (state.sharedFiles || []).slice(0, 4);

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">USER DASHBOARD</p>
        <h1>Welcome, ${escapeHtml(state.user.fullName)}</h1>
        <p>Upload new files privately, track approval decisions, and download administrator-approved shared files.</p>
      </div>
      <div class="page-header-actions">
        <button type="button" class="button button-primary" data-goto="upload">↑ Upload File</button>
        <button type="button" class="button button-muted" data-goto="shared-files">🗂 Browse Shared Files</button>
      </div>
    </div>

    <div class="kpi-grid">
      <article class="panel kpi-card">
        <div class="kpi-label"><span>Total Uploads</span><span class="kpi-icon">▤</span></div>
        <strong class="kpi-value">${stats.totalUploads}</strong>
        <span class="kpi-foot">All files submitted by you</span>
      </article>
      <article class="panel kpi-card pending">
        <div class="kpi-label"><span>Pending Approval</span><span class="kpi-icon">◷</span></div>
        <strong class="kpi-value">${stats.pendingUploads}</strong>
        <span class="kpi-foot">Private until admin reviews</span>
      </article>
      <article class="panel kpi-card approved">
        <div class="kpi-label"><span>Approved Uploads</span><span class="kpi-icon">✔</span></div>
        <strong class="kpi-value">${stats.approvedUploads}</strong>
        <span class="kpi-foot">Published to Shared Files</span>
      </article>
      <article class="panel kpi-card declined">
        <div class="kpi-label"><span>Declined Uploads</span><span class="kpi-icon">✖</span></div>
        <strong class="kpi-value">${stats.declinedUploads}</strong>
        <span class="kpi-foot">Not published publicly</span>
      </article>
    </div>

    <div class="dash-grid-2">
      <section class="panel dash-card">
        <div class="dash-card-header">
          <h3>My Recent Uploads</h3>
          <button type="button" class="link-btn small" data-goto="my-uploads">View all</button>
        </div>
        ${recentUploads.length ? `
          <div class="table-scroll">
            <table class="modern-table">
              <thead><tr><th>File</th><th>Size</th><th>Status</th><th>Uploaded</th></tr></thead>
              <tbody>
                ${recentUploads.map(u => `
                  <tr>
                    <td><div class="file-cell"><span class="file-type-icon small">${getFileIcon(u.mimeType, u.originalName)}</span><strong>${escapeHtml(u.originalName)}</strong></div></td>
                    <td>${escapeHtml(u.size)}</td>
                    <td><span class="approval-badge ${escapeHtml(u.status)}">${escapeHtml(u.status.toUpperCase())}</span></td>
                    <td>${formatDateTime(u.uploadedAt)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty-state"><strong>No uploads yet</strong><p>Upload your first file to submit it for administrator approval.</p><button type="button" class="button button-primary btn-sm" data-goto="upload">Upload File</button></div>`}
      </section>

      <section class="panel dash-card">
        <div class="dash-card-header">
          <h3>Quick Upload</h3>
          <span class="state-tag state-real">PRIVATE GATE</span>
        </div>
        <div class="upload-dropzone-lg" id="quick-dropzone" style="padding:26px 18px;">
          <div class="upload-circle">↑</div>
          <strong>Drop a file here or click to browse</strong>
          <p style="margin:0;color:#94a3b8;font-size:12px;">New uploads stay private with Pending Approval status until accepted by the administrator.</p>
          <button type="button" class="button button-primary btn-sm" id="quick-upload-trigger">Select File</button>
          <input type="file" id="quick-upload-input" hidden>
        </div>
        <div id="quick-upload-progress"></div>
      </section>
    </div>

    <section class="panel dash-card">
      <div class="dash-card-header">
        <h3>Latest Approved Shared Files (${stats.sharedFilesCount})</h3>
        <button type="button" class="link-btn small" data-goto="shared-files">Open Shared Files</button>
      </div>
      ${sharedPreview.length ? `
        <div class="drive-grid">
          ${sharedPreview.map(f => renderSharedFileCard(f)).join('')}
        </div>
      ` : `<div class="empty-state"><strong>No shared files yet</strong><p>Files approved by the administrator will appear here for all registered users.</p></div>`}
    </section>
  `;

  bindGotoButtons(main);
  bindSharedDownloadButtons(main);
  bindUploadWidget(
    document.getElementById('quick-dropzone'),
    document.getElementById('quick-upload-trigger'),
    document.getElementById('quick-upload-input'),
    document.getElementById('quick-upload-progress'),
    false
  );
}

function renderSharedFileCard(f) {
  return `
    <article class="drive-card">
      <div class="drive-card-top">
        <span class="file-type-icon">${getFileIcon(f.mimeType, f.originalName || f.name)}</span>
        <span class="approval-badge approved">Approved</span>
      </div>
      <div class="drive-card-name" title="${escapeHtml(f.originalName || f.name)}">${escapeHtml(f.originalName || f.name)}</div>
      <div class="drive-card-meta">
        <span>Size: ${escapeHtml(f.size)}</span>
        <span>By: ${escapeHtml(f.uploaderName || 'Administrator')}</span>
        <span>${formatDateTime(f.approvedAt || f.lastModified)}</span>
      </div>
      <div class="drive-card-actions">
        <button type="button" class="button button-secondary btn-sm" data-download-obj="${escapeHtml(f.name)}" data-download-name="${escapeHtml(f.originalName || f.name)}">⬇ Download</button>
      </div>
    </article>
  `;
}

function renderUserSharedFiles(main) {
  const q = state.filters.sharedSearch.trim().toLowerCase();
  const files = (state.sharedFiles || []).filter(f =>
    !q ||
    (f.name || '').toLowerCase().includes(q) ||
    (f.originalName || '').toLowerCase().includes(q) ||
    (f.uploaderName || '').toLowerCase().includes(q)
  );

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">GOOGLE DRIVE-STYLE BROWSER</p>
        <h1>Shared Files</h1>
        <p>Only files reviewed and approved by the administrator are visible and downloadable here.</p>
      </div>
      <div class="page-header-actions">
        <button type="button" class="button button-primary" data-goto="upload">↑ Upload New File</button>
      </div>
    </div>

    <div class="panel dash-card">
      <div class="view-toolbar">
        <div class="search-input-box">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="shared-search-input" placeholder="Search approved files..." value="${escapeHtml(state.filters.sharedSearch)}">
        </div>
        <div class="toolbar-right">
          <span class="state-tag state-real">${files.length} APPROVED</span>
          <div class="view-toggle">
            <button type="button" class="${state.fileViewMode === 'grid' ? 'active' : ''}" data-view-mode="grid">▦ Grid</button>
            <button type="button" class="${state.fileViewMode === 'list' ? 'active' : ''}" data-view-mode="list">≡ List</button>
          </div>
        </div>
      </div>

      ${files.length ? (state.fileViewMode === 'grid' ? `
        <div class="drive-grid">${files.map(renderSharedFileCard).join('')}</div>
      ` : `
        <div class="table-scroll">
          <table class="modern-table">
            <thead><tr><th>File Name</th><th>Size</th><th>Uploaded By</th><th>Approved</th><th>Status</th><th style="text-align:right;">Action</th></tr></thead>
            <tbody>
              ${files.map(f => `
                <tr>
                  <td><div class="file-cell"><span class="file-type-icon small">${getFileIcon(f.mimeType, f.originalName || f.name)}</span><strong>${escapeHtml(f.originalName || f.name)}</strong></div></td>
                  <td>${escapeHtml(f.size)}</td>
                  <td>${escapeHtml(f.uploaderName || 'Administrator')}</td>
                  <td>${formatDateTime(f.approvedAt || f.lastModified)}</td>
                  <td><span class="approval-badge approved">Approved</span></td>
                  <td style="text-align:right;">
                    <button type="button" class="button button-secondary btn-sm" data-download-obj="${escapeHtml(f.name)}" data-download-name="${escapeHtml(f.originalName || f.name)}">⬇ Download</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `) : `
        <div class="empty-state">
          <strong>No matching approved files</strong>
          <p>Approved files will appear here once reviewed by the administrator.</p>
        </div>
      `}
    </div>
  `;

  bindGotoButtons(main);
  bindSharedDownloadButtons(main);
  main.querySelectorAll('[data-view-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.fileViewMode = btn.dataset.viewMode;
      renderUserSharedFiles(main);
    });
  });
  document.getElementById('shared-search-input')?.addEventListener('input', e => {
    state.filters.sharedSearch = e.target.value;
    renderUserSharedFiles(main);
    const input = document.getElementById('shared-search-input');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
}

function renderUserUploadView(main) {
  const maxMb = state.userDashboard?.maxUploadMb || 100;
  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">PRIVATE SUBMISSION</p>
        <h1>Upload File</h1>
        <p>Submit a new file for administrator review. Existing files cannot be modified or overwritten.</p>
      </div>
    </div>

    <div class="panel dash-card" style="max-width:780px;">
      <div class="upload-dropzone-lg" id="main-dropzone">
        <div class="upload-circle">↑</div>
        <h3 style="margin:0;">Drag &amp; drop your file here</h3>
        <p style="margin:0;color:#94a3b8;font-size:13px;max-width:460px;">
          Maximum file size: <strong>${maxMb} MB</strong>. Your file is stored privately with <strong>Pending Approval</strong> status until accepted by the administrator.
        </p>
        <button type="button" class="button button-primary" id="main-upload-trigger">Select File from Device</button>
        <input type="file" id="main-upload-input" hidden>
      </div>
      <div id="main-upload-progress"></div>

      <div style="margin-top:22px;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">
        <div class="detail-kv"><span>Step 1 — Private Storage</span><strong>Stored privately in backend</strong></div>
        <div class="detail-kv"><span>Step 2 — Pending Review</span><strong>Admin receives actionable alert</strong></div>
        <div class="detail-kv"><span>Step 3 — Decision</span><strong>Published only if approved</strong></div>
      </div>
    </div>
  `;

  bindUploadWidget(
    document.getElementById('main-dropzone'),
    document.getElementById('main-upload-trigger'),
    document.getElementById('main-upload-input'),
    document.getElementById('main-upload-progress'),
    false
  );
}

function bindUploadWidget(dropzone, triggerBtn, fileInput, progressHost, isAdminDirect) {
  if (!dropzone || !triggerBtn || !fileInput) return;

  const startUpload = async file => {
    if (!file) return;
    if (progressHost) {
      progressHost.innerHTML = `
        <div class="upload-progress-box">
          <div style="display:flex;justify-content:space-between;font-size:12px;">
            <strong>${escapeHtml(file.name)} (${(file.size / 1024).toFixed(1)} KB)</strong>
            <span id="upload-pct-label">0%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" id="upload-pct-bar"></div></div>
          <small id="upload-state-msg" style="color:#94a3b8;">Uploading securely to server...</small>
        </div>
      `;
    }

    try {
      const result = await uploadFileWithProgress(file, pct => {
        const bar = document.getElementById('upload-pct-bar');
        const label = document.getElementById('upload-pct-label');
        if (bar) bar.style.width = `${pct}%`;
        if (label) label.textContent = `${pct}%`;
      });

      const msgEl = document.getElementById('upload-state-msg');
      if (msgEl) {
        msgEl.style.color = '#6ee7b7';
        msgEl.textContent = result.message || (isAdminDirect
          ? 'Uploaded and replicated across cluster nodes.'
          : 'Submitted privately! Status: Pending Approval.');
      }
      showToast(result.message || 'File uploaded successfully!', 'success');
      await refreshCurrentRoleData();
      renderSidebar();
    } catch (err) {
      const msgEl = document.getElementById('upload-state-msg');
      if (msgEl) {
        msgEl.style.color = '#fca5a5';
        msgEl.textContent = `Upload failed: ${err.message}`;
      }
      showToast(`Upload failed: ${err.message}`, 'error');
    }
  };

  triggerBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) {
      startUpload(fileInput.files[0]);
      fileInput.value = '';
    }
  });

  dropzone.addEventListener('dragover', e => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', e => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) startUpload(e.dataTransfer.files[0]);
  });
}

function renderUserUploadsList(main, statusFilter, heading, subtitle) {
  const q = state.filters.uploadSearch.trim().toLowerCase();
  const uploads = (state.userUploads || [])
    .filter(u => statusFilter === 'all' || u.status === statusFilter)
    .filter(u => !q || (u.originalName || '').toLowerCase().includes(q) || (u.id || '').toLowerCase().includes(q));

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">PERSONAL UPLOADS</p>
        <h1>${escapeHtml(heading)}</h1>
        <p>${escapeHtml(subtitle)}</p>
      </div>
      <div class="page-header-actions">
        <button type="button" class="button button-primary" data-goto="upload">↑ Upload New File</button>
      </div>
    </div>

    <div class="panel dash-card">
      <div class="view-toolbar">
        <div class="search-input-box">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="my-uploads-search" placeholder="Search by file name or request ID..." value="${escapeHtml(state.filters.uploadSearch)}">
        </div>
        <span class="state-tag state-real">${uploads.length} FILE(S)</span>
      </div>

      ${uploads.length ? `
        <div class="request-cards-list">
          ${uploads.map(u => `
            <article class="request-card">
              <div class="request-card-top">
                <div class="request-card-file">
                  <span class="file-type-icon small">${getFileIcon(u.mimeType, u.originalName)}</span>
                  <div>
                    <strong>${escapeHtml(u.originalName)}</strong>
                    <div style="font-size:11.5px;color:#94a3b8;">${escapeHtml(u.size)} · ${escapeHtml(u.mimeType || 'file')} · <span class="mono">${escapeHtml(u.id)}</span></div>
                  </div>
                </div>
                <span class="approval-badge ${escapeHtml(u.status)}">${u.status === 'pending' ? '◷ Pending Approval' : u.status === 'approved' ? '✔ Approved' : '✖ Declined'}</span>
              </div>
              <div class="request-meta-grid">
                <div><span>Uploaded</span><strong>${formatDateTime(u.uploadedAt)}</strong></div>
                <div><span>Status</span><strong>${escapeHtml(u.status.toUpperCase())}</strong></div>
                ${u.reviewedAt ? `<div><span>Reviewed</span><strong>${formatDateTime(u.reviewedAt)}</strong></div>` : ''}
                ${u.status === 'approved' && u.publishedObjectName ? `<div><span>Published Name</span><strong>${escapeHtml(u.publishedObjectName)}</strong></div>` : ''}
              </div>
              ${u.status === 'declined' && u.declineReason ? `
                <div class="decline-reason-box"><strong>Administrator Reason:</strong> ${escapeHtml(u.declineReason)}</div>
              ` : ''}
              <div class="request-card-actions">
                ${u.status === 'approved' && u.publishedObjectName ? `
                  <button type="button" class="button button-secondary btn-sm" data-download-obj="${escapeHtml(u.publishedObjectName)}" data-download-name="${escapeHtml(u.originalName)}">⬇ Download Approved File</button>
                ` : ''}
                ${u.status === 'declined' ? `
                  <button type="button" class="button button-primary btn-sm" data-goto="upload">↑ Submit New Upload</button>
                ` : ''}
                ${u.status === 'pending' ? `
                  <span style="font-size:11.5px;color:#fde68a;">Private — waiting for administrator decision.</span>
                ` : ''}
              </div>
            </article>
          `).join('')}
        </div>
      ` : `
        <div class="empty-state">
          <strong>No ${statusFilter === 'all' ? '' : statusFilter + ' '}uploads found</strong>
          <p>Use the Upload File section to submit a file for administrator review.</p>
        </div>
      `}
    </div>
  `;

  bindGotoButtons(main);
  bindSharedDownloadButtons(main);
  document.getElementById('my-uploads-search')?.addEventListener('input', e => {
    state.filters.uploadSearch = e.target.value;
    renderUserUploadsList(main, statusFilter, heading, subtitle);
    const input = document.getElementById('my-uploads-search');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
}

function renderUserProfile(main) {
  const stats = state.userDashboard?.stats || { totalUploads: 0, approvedUploads: 0, pendingUploads: 0, declinedUploads: 0 };
  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">ACCOUNT</p>
        <h1>My Profile</h1>
        <p>Your temporary demo identity and personal upload summary. Demo login credentials are not saved.</p>
      </div>
    </div>

    <div class="profile-grid">
      <section class="panel dash-card" style="text-align:center;display:flex;flex-direction:column;align-items:center;">
        <div class="profile-avatar-lg">${escapeHtml(getInitials(state.user.fullName))}</div>
        <h3 style="margin:0;">${escapeHtml(state.user.fullName)}</h3>
        <p style="margin:4px 0 12px;color:#94a3b8;font-size:13px;">${escapeHtml(state.user.email)}</p>
        <span class="approval-badge active">Regular User · ${escapeHtml((state.user.status || 'active').toUpperCase())}</span>
        <button type="button" class="button button-danger btn-sm" id="profile-logout-btn" style="margin-top:20px;">Logout</button>
      </section>

      <section class="panel dash-card">
        <div class="dash-card-header"><h3>Account Record</h3></div>
        <div class="detail-kv-grid">
          <div class="detail-kv"><span>Unique User ID</span><strong class="mono">${escapeHtml(state.user.id)}</strong></div>
          <div class="detail-kv"><span>Full Name</span><strong>${escapeHtml(state.user.fullName)}</strong></div>
          <div class="detail-kv"><span>Email Address</span><strong>${escapeHtml(state.user.email)}</strong></div>
          <div class="detail-kv"><span>Account Role</span><strong>Regular User</strong></div>
          <div class="detail-kv"><span>Account Created</span><strong>${formatDateTime(state.user.createdAt)}</strong></div>
          <div class="detail-kv"><span>Last Successful Login</span><strong>${formatDateTime(state.user.lastLoginAt)}</strong></div>
          <div class="detail-kv"><span>Total Uploads</span><strong>${stats.totalUploads}</strong></div>
          <div class="detail-kv"><span>Approved / Pending / Declined</span><strong>${stats.approvedUploads} / ${stats.pendingUploads} / ${stats.declinedUploads}</strong></div>
        </div>
      </section>
    </div>
  `;
  document.getElementById('profile-logout-btn')?.addEventListener('click', handleLogout);
}

// =========================================================================
// SHARED NOTIFICATIONS VIEW (User & Admin)
// =========================================================================
function renderNotificationsView(main) {
  const isAdmin = isAdministrator();
  const rawList = isAdmin ? state.adminNotifications : state.userNotifications;
  const list = state.filters.notifUnreadOnly ? rawList.filter(n => !n.isRead) : rawList;

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">NOTIFICATION CENTER</p>
        <h1>Notifications</h1>
        <p>${isAdmin ? 'Persistent alerts for new registrations, logins, and actionable file upload requests.' : 'Persistent updates on your upload approval decisions and account activity.'}</p>
      </div>
      <div class="page-header-actions">
        <button type="button" class="button button-muted btn-sm" id="toggle-unread-btn">${state.filters.notifUnreadOnly ? 'Show All' : 'Unread Only'}</button>
        <button type="button" class="button button-secondary btn-sm" id="page-mark-all-read">Mark All Read</button>
      </div>
    </div>

    <div class="panel dash-card">
      ${list.length ? `
        <div class="notif-list">
          ${list.map(n => {
            const req = isAdmin && n.relatedRequestId
              ? state.adminRequests.find(r => r.id === n.relatedRequestId)
              : null;
            const icon = n.type === 'file_uploaded' ? '📥'
              : n.type === 'file_approved' ? '✔'
              : n.type === 'file_declined' ? '✖'
              : n.type === 'user_registered' ? '👤'
              : n.type === 'user_login' ? '🔑'
              : '🔔';
            return `
              <article class="notif-card ${n.isRead ? '' : 'unread'}">
                <div class="notif-card-body">
                  <span class="notif-card-icon">${icon}</span>
                  <div class="notif-card-text">
                    <strong>${escapeHtml(n.title)} ${n.isRead ? '' : '<span class="state-tag state-real" style="margin-left:6px;">NEW</span>'}</strong>
                    <p>${escapeHtml(n.message)}</p>
                    <small>${formatDateTime(n.createdAt)}</small>
                  </div>
                </div>
                <div class="notif-card-actions">
                  ${req && req.status === 'pending' ? `
                    <button type="button" class="button button-muted btn-sm" data-ntf-view="${escapeHtml(req.id)}">Review</button>
                    <button type="button" class="button button-success btn-sm" data-ntf-approve="${escapeHtml(req.id)}">Accept</button>
                    <button type="button" class="button button-danger btn-sm" data-ntf-decline="${escapeHtml(req.id)}">Decline</button>
                  ` : ''}
                  ${!n.isRead ? `<button type="button" class="button button-muted btn-sm" data-ntf-read="${escapeHtml(n.id)}">Mark Read</button>` : ''}
                </div>
              </article>
            `;
          }).join('')}
        </div>
      ` : `
        <div class="empty-state">
          <strong>No notifications ${state.filters.notifUnreadOnly ? 'unread' : 'yet'}</strong>
          <p>Activity notifications will be saved persistently here.</p>
        </div>
      `}
    </div>
  `;

  document.getElementById('toggle-unread-btn')?.addEventListener('click', () => {
    state.filters.notifUnreadOnly = !state.filters.notifUnreadOnly;
    renderNotificationsView(main);
  });
  document.getElementById('page-mark-all-read')?.addEventListener('click', async () => {
    try {
      await apiRequest('/notifications/read-all', { method: 'POST' });
      await refreshCurrentRoleData();
      renderNotificationsView(main);
      showToast('All notifications marked as read.', 'success');
    } catch (err) { showToast(err.message, 'error'); }
  });
  main.querySelectorAll('[data-ntf-read]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest(`/notifications/${encodeURIComponent(btn.dataset.ntfRead)}/read`, { method: 'POST' });
        await refreshCurrentRoleData();
        renderNotificationsView(main);
      } catch (err) { showToast(err.message, 'error'); }
    });
  });
  main.querySelectorAll('[data-ntf-approve]').forEach(btn => {
    btn.addEventListener('click', () => approveRequestById(btn.dataset.ntfApprove, btn));
  });
  main.querySelectorAll('[data-ntf-decline]').forEach(btn => {
    btn.addEventListener('click', () => {
      const req = state.adminRequests.find(r => r.id === btn.dataset.ntfDecline);
      if (req) showDeclineModal(req);
    });
  });
  main.querySelectorAll('[data-ntf-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      const req = state.adminRequests.find(r => r.id === btn.dataset.ntfView);
      if (req) showRequestDetailsModal(req, true);
    });
  });
}

// =========================================================================
// ADMINISTRATOR DASHBOARD VIEWS
// =========================================================================
function renderAdminView(main, view) {
  switch (view) {
    case 'administrator-management':
      return renderAdministratorManagement(main);
    case 'user-management':
    case 'registered-users':
      return renderAdminUsersView(main, view === 'registered-users' ? 'Registered Users' : 'User Management');
    case 'login-activity':
      return renderAdminLoginActivity(main);
    case 'upload-requests':
      return renderAdminRequestsView(main, 'all', 'Upload Requests', 'Review every user upload request, preview files, and accept or decline publication.');
    case 'pending-approvals':
      return renderAdminRequestsView(main, 'pending', 'Pending Approvals', 'Uploads currently held privately awaiting your approval decision.');
    case 'approved-files':
      return renderAdminRequestsView(main, 'approved', 'Approved Files', 'Approved uploads published to Shared Files for all registered users.');
    case 'declined-files':
      return renderAdminRequestsView(main, 'declined', 'Declined Files', 'Declined uploads kept private from the shared section.');
    case 'all-files':
      return renderAdminAllFiles(main);
    case 'storage-nodes':
      return renderAdminStorageNodes(main);
    case 'storage-management':
      return renderAdminStorageManagement(main);
    case 'notifications':
      return renderNotificationsView(main);
    case 'activity-history':
      return renderAdminActivityHistory(main);
    case 'settings':
      return renderAdminSettings(main);
    default:
      return renderAdminOverview(main);
  }
}

function renderAdministratorManagement(main) {
  const defaultPermissions = Object.keys(ADMIN_PERMISSION_LABELS).filter(permission =>
    hasAdminPermission(permission) && ['view_dashboard', 'manage_uploads', 'manage_administrators'].includes(permission)
  );
  const permissionsMarkup = Object.entries(ADMIN_PERMISSION_LABELS).map(([key, label]) => `
    <label class="field" style="display:flex;align-items:center;gap:8px;margin:6px 0;">
      <input type="checkbox" name="invite-admin-permission" value="${key}" ${defaultPermissions.includes(key) ? 'checked' : ''}>
      <span>${label}</span>
    </label>
  `).join('');
  const createPermissionsMarkup = Object.entries(ADMIN_PERMISSION_LABELS).map(([key, label]) => `
    <label class="field" style="display:flex;align-items:center;gap:8px;margin:6px 0;">
      <input type="checkbox" name="create-admin-permission" value="${key}" ${defaultPermissions.includes(key) ? 'checked' : ''}>
      <span>${label}</span>
    </label>
  `).join('');
  const admins = state.administrators || [];
  const invitations = state.adminInvitations || [];

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">ADMINISTRATION HIERARCHY</p>
        <h1>Manage Administrators</h1>
        <p>Create administrators, manage the accounts below you, and review their access history. Founder Admin credentials cannot be changed here.</p>
      </div>
    </div>

    <section class="panel dash-card">
      <div class="dash-card-header"><h3>Add Administrator</h3></div>
      <p class="muted-copy">New administrators are permanently linked beneath your account. Passwords are stored only as secure hashes.</p>
      <form id="administrator-create-form" class="form-grid" autocomplete="off">
        <label class="field"><span>Full name</span><input id="new-admin-full-name" maxlength="100" required autocomplete="name"></label>
        <label class="field"><span>Username</span><input id="new-admin-username" minlength="3" maxlength="100" required autocomplete="username"></label>
        <label class="field"><span>Email address</span><input id="new-admin-email" type="email" required autocomplete="email"></label>
        <label class="field"><span>Initial password (12 characters minimum)</span><input id="new-admin-password" type="password" minlength="12" required autocomplete="new-password"></label>
        <div class="field"><span>Administrator permissions</span>${createPermissionsMarkup}</div>
        <button type="submit" class="button button-primary">Add Administrator</button>
      </form>
    </section>

    <section class="panel dash-card">
      <div class="dash-card-header"><h3>Invite an Administrator</h3></div>
      <p class="muted-copy">Invitations expire after 24 hours and can be used once. No email sender is configured; copy the generated link and send it to the invited email address.</p>
      <form id="admin-invite-create-form" class="form-grid">
        <label class="field"><span>Full name (optional)</span><input id="admin-invite-full-name" maxlength="100" autocomplete="name"></label>
        <label class="field"><span>Email address</span><input id="admin-invite-email" type="email" required autocomplete="email"></label>
        <div class="field"><span>Role</span><strong>Administrator</strong></div>
        <div class="field"><span>Administrator permissions</span>${permissionsMarkup}</div>
        <button type="submit" class="button button-primary">Create One-Time Invitation</button>
      </form>
      ${state.adminInviteLink ? `
        <div class="field" style="margin-top:16px;">
          <span>Copy this invitation link now; it is not stored for later retrieval.</span>
          <div class="view-toolbar">
            <input id="admin-invite-link" readonly value="${escapeHtml(state.adminInviteLink)}">
            <button type="button" class="button button-secondary" id="copy-admin-invite-link">Copy Link</button>
          </div>
        </div>
      ` : ''}
    </section>

    <section class="panel dash-card">
      <div class="dash-card-header"><h3>Administrator Accounts</h3><span class="state-tag state-real">${admins.length} ACCOUNT(S)</span></div>
      ${admins.length ? admins.map(admin => `
        <article class="panel dash-card" style="margin-top:12px;">
          <div class="dash-card-header">
            <div><h3>${escapeHtml(admin.fullName)}</h3><p>${escapeHtml(admin.email || admin.username)}</p></div>
            <span class="approval-badge ${admin.status === 'active' ? 'active' : admin.status === 'pending' ? 'pending' : 'suspended'}">${admin.isPrimarySuperAdmin ? 'FOUNDER ADMIN' : escapeHtml(admin.status === 'pending' ? 'PENDING APPROVAL' : admin.status.toUpperCase())}</span>
          </div>
          <div class="detail-kv-grid">
            <div class="detail-kv"><span>Role</span><strong>${escapeHtml(admin.role.replace('_', ' ').toUpperCase())}</strong></div>
            <div class="detail-kv"><span>Username</span><strong>${escapeHtml(admin.username || '')}</strong></div>
            <div class="detail-kv"><span>Created by</span><strong>${escapeHtml(admin.createdByName || 'Unknown')}</strong></div>
            <div class="detail-kv"><span>Managed by</span><strong>${escapeHtml(admin.parentAdminName || '—')}</strong></div>
            <div class="detail-kv"><span>Registered</span><strong>${formatDateTime(admin.createdAt)}</strong></div>
            <div class="detail-kv"><span>Last login</span><strong>${formatDateTime(admin.lastLoginAt)}</strong></div>
          </div>
          ${admin.isPrimarySuperAdmin ? '' : `
            <details style="margin-top:14px;">
              <summary style="cursor:pointer;font-weight:700;">Edit administrator access</summary>
              <div class="form-grid" style="margin-top:12px;">
                <label class="field"><span>Full name</span><input data-admin-full-name="${escapeHtml(admin.id)}" value="${escapeHtml(admin.fullName)}" maxlength="100" ${admin.status === 'removed' ? 'disabled' : ''}></label>
                <label class="field"><span>Username</span><input data-admin-username="${escapeHtml(admin.id)}" value="${escapeHtml(admin.username || '')}" minlength="3" maxlength="100" ${admin.status === 'removed' ? 'disabled' : ''}></label>
                <label class="field"><span>Email address</span><input data-admin-email="${escapeHtml(admin.id)}" type="email" value="${escapeHtml(admin.email || '')}" ${admin.status === 'removed' ? 'disabled' : ''}></label>
                <label class="field"><span>Reset password (leave blank to keep current)</span><input data-admin-password="${escapeHtml(admin.id)}" type="password" minlength="12" autocomplete="new-password" ${admin.status === 'removed' ? 'disabled' : ''}></label>
              </div>
              <div class="view-toolbar" style="margin-top:12px;">
                <label class="field"><span>Status</span>
                  <select class="select-control" data-admin-status="${escapeHtml(admin.id)}" ${admin.status === 'removed' ? 'disabled' : ''}>
                    ${admin.status === 'pending' ? '<option value="pending">Pending approval</option>' : ''}
                    <option value="active" ${admin.status === 'active' || admin.status === 'pending' ? 'selected' : ''}>Active</option>
                    <option value="suspended" ${admin.status === 'suspended' ? 'selected' : ''}>Suspended</option>
                  </select>
                </label>
              </div>
              <div class="form-grid">
                ${Object.entries(ADMIN_PERMISSION_LABELS).map(([key, label]) => `
                  <label class="field" style="display:flex;align-items:center;gap:8px;margin:4px 0;">
                    <input type="checkbox" data-admin-permission="${escapeHtml(admin.id)}" value="${key}"
                      ${admin.permissions?.includes(key) ? 'checked' : ''}
                      ${admin.status === 'removed' ? 'disabled' : ''}>
                    <span>${label}</span>
                  </label>
                `).join('')}
              </div>
              <div class="dash-card-header">
                ${admin.status === 'removed' ? '<span>This account has been removed.</span>' : `<button type="button" class="button button-primary btn-sm" data-save-admin="${escapeHtml(admin.id)}">${admin.status === 'pending' ? 'Approve Administrator' : 'Save Changes'}</button>`}
                ${admin.status === 'removed' ? '' : `<button type="button" class="button button-danger btn-sm" data-remove-admin="${escapeHtml(admin.id)}">Remove Administrator</button>`}
              </div>
            </details>
          `}
          <details style="margin-top:12px;">
            <summary style="cursor:pointer;font-weight:700;">View login history (${admin.loginHistory?.length || 0})</summary>
            ${admin.loginHistory?.length ? `<div class="table-scroll"><table class="modern-table"><thead><tr><th>Event</th><th>Time</th><th>IP address</th></tr></thead><tbody>
              ${admin.loginHistory.map(entry => `<tr><td>${escapeHtml(entry.eventType)}</td><td>${formatDateTime(entry.createdAt)}</td><td>${escapeHtml(entry.ip || 'unknown')}</td></tr>`).join('')}
            </tbody></table></div>` : '<p class="muted-copy">No login activity recorded.</p>'}
          </details>
        </article>
      `).join('') : `<div class="empty-state"><strong>No administrators found</strong></div>`}
    </section>

    <section class="panel dash-card">
      <div class="dash-card-header"><h3>Pending Invitations</h3></div>
      ${invitations.length ? `
        <div class="table-scroll"><table class="modern-table">
          <thead><tr><th>Email</th><th>Role</th><th>Expires</th><th>Action</th></tr></thead>
          <tbody>${invitations.map(invite => `
            <tr>
              <td>${escapeHtml(invite.email)}</td>
              <td>${escapeHtml(invite.role.replace('_', ' ').toUpperCase())}</td>
              <td>${formatDateTime(invite.expiresAt)}</td>
              <td><button type="button" class="button button-danger btn-sm" data-revoke-invite="${escapeHtml(invite.id)}">Revoke</button></td>
            </tr>
          `).join('')}</tbody>
        </table></div>
      ` : `<div class="empty-state"><strong>No pending invitations</strong></div>`}
    </section>

    ${state.user.isPrimarySuperAdmin ? `<section class="panel dash-card">
      <div class="dash-card-header"><h3>Change Primary Super Admin Credentials</h3></div>
      <p class="muted-copy">This changes only the fields you fill in. Your current password is required, and all existing Super Admin sessions will be revoked.</p>
      <form id="primary-credentials-form" class="form-grid" autocomplete="off">
        <label class="field"><span>Current password</span><input id="primary-current-password" type="password" required autocomplete="current-password"></label>
        <label class="field"><span>New username (leave blank to keep current)</span><input id="primary-new-username" autocomplete="username"></label>
        <label class="field"><span>New password (leave blank to keep current)</span><input id="primary-new-password" type="password" minlength="12" autocomplete="new-password"></label>
        <button type="submit" class="button button-warning">Update Credentials</button>
      </form>
    </section>` : ''}
  `;

  document.getElementById('administrator-create-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const permissions = [...main.querySelectorAll('[name="create-admin-permission"]:checked')].map(input => input.value);
    try {
      await apiRequest('/admin/administrators', {
        method: 'POST',
        body: JSON.stringify({
          fullName: document.getElementById('new-admin-full-name').value.trim(),
          username: document.getElementById('new-admin-username').value.trim(),
          email: document.getElementById('new-admin-email').value.trim(),
          password: document.getElementById('new-admin-password').value,
          permissions
        })
      });
      showToast('Administrator account created. Share its credentials securely.', 'success');
      await refreshCurrentRoleData();
      renderCurrentView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('admin-invite-create-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const permissions = [...main.querySelectorAll('[name="invite-admin-permission"]:checked')].map(input => input.value);
    try {
      const result = await apiRequest('/admin/administrators/invitations', {
        method: 'POST',
        body: JSON.stringify({
          email: document.getElementById('admin-invite-email').value.trim(),
          fullName: document.getElementById('admin-invite-full-name').value.trim(),
          role: 'admin',
          permissions
        })
      });
      const inviteUrl = new URL(location.href);
      inviteUrl.searchParams.set('adminInvite', result.token);
      inviteUrl.hash = '';
      state.adminInviteLink = inviteUrl.toString();
      showToast('One-time administrator invitation created.', 'success');
      await refreshCurrentRoleData();
      renderCurrentView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('copy-admin-invite-link')?.addEventListener('click', async () => {
    const input = document.getElementById('admin-invite-link');
    try {
      await navigator.clipboard.writeText(input.value);
      showToast('Invitation link copied. Send it only to the invited administrator.', 'success');
    } catch {
      input.focus();
      input.select();
      showToast('Copy was blocked; select the link and copy it manually.', 'warning');
    }
  });

  main.querySelectorAll('[data-save-admin]').forEach(button => {
    button.addEventListener('click', async () => {
      const id = button.dataset.saveAdmin;
      const permissions = [...main.querySelectorAll(`[data-admin-permission="${CSS.escape(id)}"]:checked`)].map(input => input.value);
      const status = main.querySelector(`[data-admin-status="${CSS.escape(id)}"]`).value;
      const password = main.querySelector(`[data-admin-password="${CSS.escape(id)}"]`).value;
      const body = {
        fullName: main.querySelector(`[data-admin-full-name="${CSS.escape(id)}"]`).value.trim(),
        username: main.querySelector(`[data-admin-username="${CSS.escape(id)}"]`).value.trim(),
        email: main.querySelector(`[data-admin-email="${CSS.escape(id)}"]`).value.trim(),
        status,
        permissions
      };
      if (password) body.password = password;
      try {
        await apiRequest(`/admin/administrators/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(body)
        });
        showToast('Administrator access updated.', 'success');
        await refreshCurrentRoleData();
        renderCurrentView();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-remove-admin]').forEach(button => {
    button.addEventListener('click', async () => {
      const admin = admins.find(item => item.id === button.dataset.removeAdmin);
      if (!admin || !window.confirm(`Remove ${admin.fullName} (${admin.email})? Their active sessions will be revoked immediately. Any direct reports will be reassigned to the current manager.`)) return;
      try {
        await apiRequest(`/admin/administrators/${encodeURIComponent(admin.id)}`, { method: 'DELETE' });
        showToast('Administrator access removed and sessions revoked.', 'success');
        await refreshCurrentRoleData();
        renderCurrentView();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-revoke-invite]').forEach(button => {
    button.addEventListener('click', async () => {
      if (!window.confirm('Revoke this pending administrator invitation?')) return;
      try {
        await apiRequest(`/admin/administrators/invitations/${encodeURIComponent(button.dataset.revokeInvite)}`, { method: 'DELETE' });
        showToast('Administrator invitation revoked.', 'success');
        await refreshCurrentRoleData();
        renderCurrentView();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.getElementById('primary-credentials-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const username = document.getElementById('primary-new-username').value;
    const password = document.getElementById('primary-new-password').value;
    const body = { currentPassword: document.getElementById('primary-current-password').value };
    if (username) body.username = username;
    if (password) body.password = password;
    if (!username && !password) {
      showToast('Enter a new username, password, or both.', 'error');
      return;
    }
    try {
      await apiRequest('/admin/administrators/credentials', {
        method: 'PATCH',
        body: JSON.stringify(body)
      });
      clearSession();
      showAuthScreen('admin', 'Credentials updated. Sign in again with the updated account.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function renderAdminOverview(main) {
  const d = state.adminDashboard || {};
  const s = d.summary || {};
  const recentRegs = d.recentRegistrations || [];
  const recentLogins = d.recentLogins || [];
  const pendingReqs = (state.adminRequests || []).filter(r => r.status === 'pending').slice(0, 4);

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">ADMINISTRATOR CONTROL CENTER</p>
        <h1>System Overview</h1>
        <p>Live backend telemetry across registered users, upload approvals, and the 4-node storage cluster.</p>
      </div>
      <div class="page-header-actions">
        <button type="button" class="button button-primary" data-goto="pending-approvals">◷ Review Pending (${s.pendingApprovals || 0})</button>
        <button type="button" class="button button-muted" data-goto="storage-nodes">▦ Storage Nodes</button>
      </div>
    </div>

    <div class="kpi-grid">
      <article class="panel kpi-card users">
        <div class="kpi-label"><span>Registered Users</span><span class="kpi-icon">👥</span></div>
        <strong class="kpi-value">${s.totalUsers ?? 0}</strong>
        <span class="kpi-foot">${s.activeUsers ?? 0} active · ${s.suspendedUsers ?? 0} suspended</span>
      </article>
      <article class="panel kpi-card">
        <div class="kpi-label"><span>Total Uploaded Files</span><span class="kpi-icon">▤</span></div>
        <strong class="kpi-value">${s.totalUploadedFiles ?? 0}</strong>
        <span class="kpi-foot">${s.totalStoredObjects ?? 0} replicated object(s)</span>
      </article>
      <article class="panel kpi-card pending">
        <div class="kpi-label"><span>Pending Approvals</span><span class="kpi-icon">◷</span></div>
        <strong class="kpi-value">${s.pendingApprovals ?? 0}</strong>
        <span class="kpi-foot">Awaiting review decision</span>
      </article>
      <article class="panel kpi-card approved">
        <div class="kpi-label"><span>Approved Files</span><span class="kpi-icon">✔</span></div>
        <strong class="kpi-value">${s.approvedFiles ?? 0}</strong>
        <span class="kpi-foot">Visible to registered users</span>
      </article>
      <article class="panel kpi-card declined">
        <div class="kpi-label"><span>Declined Files</span><span class="kpi-icon">✖</span></div>
        <strong class="kpi-value">${s.declinedFiles ?? 0}</strong>
        <span class="kpi-foot">Blocked from shared view</span>
      </article>
      <article class="panel kpi-card">
        <div class="kpi-label"><span>Total Storage Used</span><span class="kpi-icon">◫</span></div>
        <strong class="kpi-value">${escapeHtml(s.totalStorageUsed || '0 B')}</strong>
        <span class="kpi-foot">of ${escapeHtml(s.totalStorageCapacity || '400.0 GB')} aggregate</span>
      </article>
      <article class="panel kpi-card">
        <div class="kpi-label"><span>Storage Nodes</span><span class="kpi-icon">▦</span></div>
        <strong class="kpi-value">${s.healthyNodes ?? 4} / ${s.totalStorageNodes ?? 4}</strong>
        <span class="kpi-foot">${escapeHtml(d.overview?.replicationHealth || 'Healthy')}</span>
      </article>
      <article class="panel kpi-card">
        <div class="kpi-label"><span>Unread Alerts</span><span class="kpi-icon">🔔</span></div>
        <strong class="kpi-value">${s.unreadNotifications ?? 0}</strong>
        <span class="kpi-foot">Persistent admin notifications</span>
      </article>
    </div>

    ${pendingReqs.length ? `
      <section class="panel dash-card" style="margin-bottom:20px;border-color:rgba(245,158,11,.35);">
        <div class="dash-card-header">
          <h3>◷ Pending Upload Requests Requiring Action</h3>
          <button type="button" class="link-btn small" data-goto="pending-approvals">View all pending</button>
        </div>
        <div class="request-cards-list">
          ${pendingReqs.map(r => renderAdminRequestCard(r)).join('')}
        </div>
      </section>
    ` : ''}

    <div class="dash-grid-2">
      <section class="panel dash-card">
        <div class="dash-card-header">
          <h3>Recent Registrations</h3>
          <button type="button" class="link-btn small" data-goto="registered-users">Manage users</button>
        </div>
        ${recentRegs.length ? `
          <div class="table-scroll">
            <table class="modern-table">
              <thead><tr><th>Name</th><th>Email</th><th>Joined</th><th>Uploads</th></tr></thead>
              <tbody>
                ${recentRegs.map(u => `
                  <tr>
                    <td><strong>${escapeHtml(u.fullName)}</strong></td>
                    <td>${escapeHtml(u.email)}</td>
                    <td>${formatDateTime(u.createdAt)}</td>
                    <td>${u.totalUploads || 0}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty-state"><strong>No registered users yet</strong><p>Demo logins do not create permanent user accounts.</p></div>`}
      </section>

      <section class="panel dash-card">
        <div class="dash-card-header">
          <h3>Recent Login Activity</h3>
          <button type="button" class="link-btn small" data-goto="login-activity">Full history</button>
        </div>
        ${recentLogins.length ? `
          <div class="table-scroll">
            <table class="modern-table">
              <thead><tr><th>User</th><th>Event</th><th>Time</th></tr></thead>
              <tbody>
                ${recentLogins.map(l => `
                  <tr>
                    <td><strong>${escapeHtml(l.fullName || l.emailOrUsername)}</strong></td>
                    <td><span class="state-tag ${l.eventType === 'login_failed' ? 'state-error' : 'state-real'}">${escapeHtml(l.eventType)}</span></td>
                    <td>${formatDateTime(l.createdAt)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty-state"><strong>No login activity yet</strong><p>Registrations and successful logins are logged here.</p></div>`}
      </section>
    </div>
  `;

  bindGotoButtons(main);
  bindAdminRequestActions(main);
}

function renderAdminUsersView(main, heading) {
  const q = state.filters.userSearch.trim().toLowerCase();
  const st = state.filters.userStatus;
  const users = (state.adminUsers || [])
    .filter(u => st === 'all' || u.status === st)
    .filter(u => !q || (u.id || '').toLowerCase().includes(q) || (u.fullName || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q));

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">USER RECORDS</p>
        <h1>${escapeHtml(heading)}</h1>
        <p>Permanent database records of regular user accounts. Passwords are encrypted with scrypt and never displayed.</p>
      </div>
    </div>

    <div class="panel dash-card">
      <div class="view-toolbar">
        <div class="search-input-box">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="admin-user-search" placeholder="Search by ID, name, or email..." value="${escapeHtml(state.filters.userSearch)}">
        </div>
        <div class="toolbar-right">
          <select class="select-control" id="admin-user-status">
            <option value="all" ${st === 'all' ? 'selected' : ''}>All statuses</option>
            <option value="active" ${st === 'active' ? 'selected' : ''}>Active</option>
            <option value="suspended" ${st === 'suspended' ? 'selected' : ''}>Suspended</option>
          </select>
          <span class="state-tag state-real">${users.length} USER(S)</span>
        </div>
      </div>

      ${users.length ? `
        <div class="table-scroll">
          <table class="modern-table">
            <thead>
              <tr>
                <th>User ID</th>
                <th>Full Name</th>
                <th>Email</th>
                <th>Registered</th>
                <th>Last Login</th>
                <th>Status</th>
                <th>Uploads (T/A/P/D)</th>
                <th style="text-align:right;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${users.map(u => `
                <tr>
                  <td class="mono">${escapeHtml(u.id)}</td>
                  <td><strong>${escapeHtml(u.fullName)}</strong></td>
                  <td>${escapeHtml(u.email)}</td>
                  <td>${formatDateTime(u.createdAt)}</td>
                  <td>${formatDateTime(u.lastLoginAt)}</td>
                  <td><span class="approval-badge ${escapeHtml(u.status)}">${escapeHtml(u.status.toUpperCase())}</span></td>
                  <td><strong>${u.totalUploads}</strong> <span style="color:#94a3b8;">(${u.approvedUploads}/${u.pendingUploads}/${u.declinedUploads})</span></td>
                  <td>
                    <div class="table-actions-wrap">
                      <button type="button" class="button button-secondary btn-sm" data-view-user="${escapeHtml(u.id)}">View Details</button>
                      <button type="button" class="button ${u.status === 'active' ? 'button-warning' : 'button-success'} btn-sm" data-toggle-user="${escapeHtml(u.id)}" data-next-status="${u.status === 'active' ? 'suspended' : 'active'}">
                        ${u.status === 'active' ? 'Suspend' : 'Activate'}
                      </button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="empty-state"><strong>No users found</strong><p>Temporary demo identities are not saved as user accounts.</p></div>`}
    </div>
  `;

  document.getElementById('admin-user-search')?.addEventListener('input', e => {
    state.filters.userSearch = e.target.value;
    renderAdminUsersView(main, heading);
    const input = document.getElementById('admin-user-search');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
  document.getElementById('admin-user-status')?.addEventListener('change', e => {
    state.filters.userStatus = e.target.value;
    renderAdminUsersView(main, heading);
  });
  main.querySelectorAll('[data-view-user]').forEach(btn => {
    btn.addEventListener('click', () => showUserDetailsModal(btn.dataset.viewUser));
  });
  main.querySelectorAll('[data-toggle-user]').forEach(btn => {
    btn.addEventListener('click', () => {
      const user = state.adminUsers.find(u => u.id === btn.dataset.toggleUser);
      if (user) confirmToggleUserStatus(user, btn.dataset.nextStatus);
    });
  });
}

function renderAdminLoginActivity(main) {
  const q = state.filters.loginSearch.trim().toLowerCase();
  const type = state.filters.loginType;
  const records = (state.adminLoginActivity || [])
    .filter(r => type === 'all' || r.eventType === type)
    .filter(r => !q || (r.fullName || '').toLowerCase().includes(q) || (r.emailOrUsername || '').toLowerCase().includes(q) || (r.userId || '').toLowerCase().includes(q));

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">SECURITY AUDIT</p>
        <h1>Login Activity</h1>
        <p>Persistent history of account registrations, user logins, admin sign-ins, logouts, and failed attempts.</p>
      </div>
    </div>

    <div class="panel dash-card">
      <div class="view-toolbar">
        <div class="search-input-box">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="login-search-input" placeholder="Search name, email, or user ID..." value="${escapeHtml(state.filters.loginSearch)}">
        </div>
        <div class="toolbar-right">
          <select class="select-control" id="login-type-select">
            <option value="all" ${type === 'all' ? 'selected' : ''}>All events</option>
            <option value="register" ${type === 'register' ? 'selected' : ''}>Registrations</option>
            <option value="login" ${type === 'login' ? 'selected' : ''}>User Logins</option>
            <option value="admin_login" ${type === 'admin_login' ? 'selected' : ''}>Admin Logins</option>
            <option value="logout" ${type === 'logout' ? 'selected' : ''}>Logouts</option>
            <option value="login_failed" ${type === 'login_failed' ? 'selected' : ''}>Failed Attempts</option>
          </select>
          <span class="state-tag state-real">${records.length} RECORD(S)</span>
        </div>
      </div>

      ${records.length ? `
        <div class="table-scroll">
          <table class="modern-table">
            <thead><tr><th>Timestamp</th><th>Event</th><th>Name</th><th>Account</th><th>Role</th><th>IP Address</th></tr></thead>
            <tbody>
              ${records.map(r => `
                <tr>
                  <td>${formatDateTime(r.createdAt)}</td>
                  <td><span class="state-tag ${r.eventType === 'login_failed' ? 'state-error' : r.eventType === 'admin_login' ? 'state-admin' : 'state-real'}">${escapeHtml(r.eventType.toUpperCase())}</span></td>
                  <td><strong>${escapeHtml(r.fullName || '—')}</strong></td>
                  <td>${escapeHtml(r.emailOrUsername)}</td>
                  <td>${escapeHtml((r.role || 'user').toUpperCase())}</td>
                  <td class="mono">${escapeHtml(r.ip || 'unknown')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="empty-state"><strong>No login records found</strong><p>Demo authentication is temporary and is not written to login history.</p></div>`}
    </div>
  `;

  document.getElementById('login-search-input')?.addEventListener('input', e => {
    state.filters.loginSearch = e.target.value;
    renderAdminLoginActivity(main);
    const input = document.getElementById('login-search-input');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
  document.getElementById('login-type-select')?.addEventListener('change', e => {
    state.filters.loginType = e.target.value;
    renderAdminLoginActivity(main);
  });
}

function renderAdminRequestCard(r) {
  return `
    <article class="request-card">
      <div class="request-card-top">
        <div class="request-card-file">
          <span class="file-type-icon small">${getFileIcon(r.mimeType, r.originalName)}</span>
          <div>
            <strong>${escapeHtml(r.originalName)}</strong>
            <div style="font-size:11.5px;color:#94a3b8;"><span class="mono">${escapeHtml(r.id)}</span> · ${escapeHtml(r.mimeType || 'application/octet-stream')} · ${escapeHtml(r.size)}</div>
          </div>
        </div>
        <span class="approval-badge ${escapeHtml(r.status)}">${r.status === 'pending' ? '◷ Pending' : r.status === 'approved' ? '✔ Approved' : '✖ Declined'}</span>
      </div>

      <div class="request-meta-grid">
        <div><span>Uploader Name</span><strong>${escapeHtml(r.uploaderName)}</strong></div>
        <div><span>Uploader Email</span><strong>${escapeHtml(r.uploaderEmail)}</strong></div>
        <div><span>Uploader ID</span><strong class="mono">${escapeHtml(r.uploaderId)}</strong></div>
        <div><span>Upload Date / Time</span><strong>${formatDateTime(r.uploadedAt)}</strong></div>
      </div>

      ${r.declineReason ? `<div class="decline-reason-box"><strong>Decline Reason:</strong> ${escapeHtml(r.declineReason)}</div>` : ''}

      <div class="request-card-actions">
        <button type="button" class="button button-muted btn-sm" data-req-details="${escapeHtml(r.id)}">View Details</button>
        <button type="button" class="button button-secondary btn-sm" data-req-preview="${escapeHtml(r.id)}">👁 Preview</button>
        <button type="button" class="button button-muted btn-sm" data-req-download="${escapeHtml(r.id)}">⬇ Download</button>
        ${r.status === 'pending' || r.status === 'declined' ? `
          <button type="button" class="button button-success btn-sm" data-req-approve="${escapeHtml(r.id)}">✔ Accept</button>
        ` : ''}
        ${r.status === 'pending' ? `
          <button type="button" class="button button-danger btn-sm" data-req-decline="${escapeHtml(r.id)}">✖ Decline</button>
        ` : ''}
      </div>
    </article>
  `;
}

function bindAdminRequestActions(container) {
  container.querySelectorAll('[data-req-details]').forEach(btn => {
    btn.addEventListener('click', () => {
      const req = state.adminRequests.find(r => r.id === btn.dataset.reqDetails);
      if (req) showRequestDetailsModal(req, false);
    });
  });
  container.querySelectorAll('[data-req-preview]').forEach(btn => {
    btn.addEventListener('click', () => {
      const req = state.adminRequests.find(r => r.id === btn.dataset.reqPreview);
      if (req) showRequestDetailsModal(req, true);
    });
  });
  container.querySelectorAll('[data-req-download]').forEach(btn => {
    btn.addEventListener('click', () => {
      const req = state.adminRequests.find(r => r.id === btn.dataset.reqDownload);
      if (req) downloadFile(`/admin/requests/${encodeURIComponent(req.id)}/download`, req.originalName);
    });
  });
  container.querySelectorAll('[data-req-approve]').forEach(btn => {
    btn.addEventListener('click', () => approveRequestById(btn.dataset.reqApprove, btn));
  });
  container.querySelectorAll('[data-req-decline]').forEach(btn => {
    btn.addEventListener('click', () => {
      const req = state.adminRequests.find(r => r.id === btn.dataset.reqDecline);
      if (req) showDeclineModal(req);
    });
  });
}

function renderAdminRequestsView(main, statusFilter, heading, subtitle) {
  const q = state.filters.reqSearch.trim().toLowerCase();
  const requests = (state.adminRequests || [])
    .filter(r => statusFilter === 'all' || r.status === statusFilter)
    .filter(r => !q || (r.id || '').toLowerCase().includes(q) || (r.originalName || '').toLowerCase().includes(q) || (r.uploaderName || '').toLowerCase().includes(q) || (r.uploaderEmail || '').toLowerCase().includes(q));

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">APPROVAL WORKFLOW</p>
        <h1>${escapeHtml(heading)}</h1>
        <p>${escapeHtml(subtitle)}</p>
      </div>
    </div>

    <div class="panel dash-card">
      <div class="view-toolbar">
        <div class="search-input-box">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="req-search-input" placeholder="Search file, uploader, email, or request ID..." value="${escapeHtml(state.filters.reqSearch)}">
        </div>
        <span class="state-tag state-real">${requests.length} REQUEST(S)</span>
      </div>

      ${requests.length ? `
        <div class="request-cards-list">
          ${requests.map(renderAdminRequestCard).join('')}
        </div>
      ` : `
        <div class="empty-state">
          <strong>No ${statusFilter === 'all' ? '' : statusFilter + ' '}upload requests</strong>
          <p>When regular users upload files, they appear here for review.</p>
        </div>
      `}
    </div>
  `;

  bindAdminRequestActions(main);
  document.getElementById('req-search-input')?.addEventListener('input', e => {
    state.filters.reqSearch = e.target.value;
    renderAdminRequestsView(main, statusFilter, heading, subtitle);
    const input = document.getElementById('req-search-input');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
}

function renderAdminAllFiles(main) {
  const objects = state.adminDashboard?.objects || [];
  const q = state.filters.objectSearch.trim().toLowerCase();
  const filter = state.filters.objectFilter;
  const recentAfter = Date.now() - 24 * 60 * 60 * 1000;

  const filtered = objects.filter(obj => {
    const matchesQ = !q || (obj.name || '').toLowerCase().includes(q) || (obj.uploaderName || '').toLowerCase().includes(q);
    const matchesF = filter === 'all' ||
      (filter === 'large' && Number(obj.sizeBytes) > 1024 * 1024) ||
      (filter === 'recent' && Date.parse(obj.lastModified) >= recentAfter);
    return matchesQ && matchesF;
  });

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">OBJECT BROWSER (ADMIN)</p>
        <h1>All Cluster Files</h1>
        <p>Full administrative access to stored objects, replica placement, corruption testing, and deletion.</p>
      </div>
    </div>

    <div class="panel dash-card" style="margin-bottom:18px;">
      <div class="dash-card-header">
        <h3>Admin Direct Upload (Auto-Approved)</h3>
        <span class="state-tag state-admin">ADMIN PRIVILEGE</span>
      </div>
      <div class="upload-dropzone-lg" id="admin-dropzone" style="padding:24px 18px;">
        <strong>Drag &amp; drop a file to replicate directly across cluster nodes</strong>
        <button type="button" class="button button-primary btn-sm" id="admin-upload-trigger">Select File</button>
        <input type="file" id="admin-upload-input" hidden>
      </div>
      <div id="admin-upload-progress"></div>
    </div>

    <div class="panel dash-card">
      <div class="view-toolbar">
        <div class="search-input-box">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="admin-obj-search" placeholder="Search objects..." value="${escapeHtml(state.filters.objectSearch)}">
        </div>
        <div class="toolbar-right">
          <select class="select-control" id="admin-obj-filter">
            <option value="all" ${filter === 'all' ? 'selected' : ''}>All objects</option>
            <option value="large" ${filter === 'large' ? 'selected' : ''}>Over 1 MB</option>
            <option value="recent" ${filter === 'recent' ? 'selected' : ''}>Last 24 hours</option>
          </select>
          <span class="state-tag state-real">${filtered.length} OBJECT(S)</span>
        </div>
      </div>

      ${filtered.length ? `
        <div class="table-scroll">
          <table class="modern-table">
            <thead><tr><th>Object Name</th><th>Size</th><th>Replicas</th><th>Uploaded By</th><th>Status</th><th style="text-align:right;">Actions</th></tr></thead>
            <tbody>
              ${filtered.map(obj => {
                const statusClass = obj.status === 'available' ? 'status-available' : obj.status === 'degraded' ? 'status-degraded' : 'status-offline';
                return `
                  <tr>
                    <td>
                      <div class="file-cell">
                        <span class="file-type-icon small">${getFileIcon(obj.mimeType, obj.originalName || obj.name)}</span>
                        <div>
                          <strong>${escapeHtml(obj.name)}</strong>
                          <div style="font-size:10.5px;color:#7c8ea9;">${formatDateTime(obj.lastModified)}</div>
                        </div>
                      </div>
                    </td>
                    <td>${escapeHtml(obj.size)}</td>
                    <td><span class="replica-badge">${(obj.replicas || []).length}x (${escapeHtml((obj.replicas || []).join(', '))})</span></td>
                    <td>${escapeHtml(obj.uploaderName || 'Administrator')}</td>
                    <td><span class="status-pill ${statusClass}">${escapeHtml((obj.status || 'available').toUpperCase())}</span></td>
                    <td>
                      <div class="table-actions-wrap">
                        <button type="button" class="action-btn btn-download" data-admin-download="${escapeHtml(obj.name)}" data-admin-dname="${escapeHtml(obj.originalName || obj.name)}">⬇ Download</button>
                        <button type="button" class="action-btn btn-corrupt" data-admin-corrupt="${escapeHtml(obj.name)}">⚡ Corrupt</button>
                        <button type="button" class="action-btn btn-delete" data-admin-delete="${escapeHtml(obj.name)}">✖ Delete</button>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="empty-state"><strong>No objects stored yet</strong><p>Approved user uploads and admin direct uploads will appear here.</p></div>`}
    </div>
  `;

  bindUploadWidget(
    document.getElementById('admin-dropzone'),
    document.getElementById('admin-upload-trigger'),
    document.getElementById('admin-upload-input'),
    document.getElementById('admin-upload-progress'),
    true
  );

  document.getElementById('admin-obj-search')?.addEventListener('input', e => {
    state.filters.objectSearch = e.target.value;
    renderAdminAllFiles(main);
    const input = document.getElementById('admin-obj-search');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
  document.getElementById('admin-obj-filter')?.addEventListener('change', e => {
    state.filters.objectFilter = e.target.value;
    renderAdminAllFiles(main);
  });

  main.querySelectorAll('[data-admin-download]').forEach(btn => {
    btn.addEventListener('click', () => downloadFile(`/objects/${encodeURIComponent(btn.dataset.adminDownload)}/download`, btn.dataset.adminDname));
  });
  main.querySelectorAll('[data-admin-corrupt]').forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.adminCorrupt;
      showConfirmModal({
        title: 'Simulate Replica Corruption',
        message: `Inject test corruption into a replica of "${name}"? You can detect and heal it from Storage Management -> Integrity Check.`,
        confirmLabel: '⚡ Corrupt Replica',
        confirmClass: 'button-warning',
        onConfirm: async () => {
          await apiRequest(`/objects/${encodeURIComponent(name)}/corrupt`, { method: 'POST' });
          showToast(`Corrupted replica of "${name}". Run integrity check to detect and repair!`, 'warning');
          await refreshCurrentRoleData();
          renderCurrentView();
        }
      });
    });
  });
  main.querySelectorAll('[data-admin-delete]').forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.adminDelete;
      showConfirmModal({
        title: 'Delete Object Permanently',
        message: `Are you sure you want to permanently delete "${name}" from all distributed storage nodes? This cannot be undone.`,
        confirmLabel: 'Delete Permanently',
        confirmClass: 'button-danger',
        onConfirm: async () => {
          await apiRequest(`/objects/${encodeURIComponent(name)}`, { method: 'DELETE' });
          showToast(`Deleted "${name}" from cluster.`, 'success');
          await refreshCurrentRoleData();
          renderCurrentView();
        }
      });
    });
  });
}

function renderAdminStorageNodes(main) {
  const nodes = state.adminDashboard?.nodes || [];
  const healthyCount = nodes.filter(n => n.status === 'healthy').length;
  const glowColors = [
    ['#00e5ff', '#006aff'],
    ['#a855f7', '#6366f1'],
    ['#00ffb3', '#0ea5e9'],
    ['#ff6b6b', '#f59e0b']
  ];

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">FAULT TOLERANCE &amp; INFRASTRUCTURE</p>
        <h1>Storage Nodes</h1>
        <p>Simulate node outages and verify quorum survival exclusively under administrator control.</p>
      </div>
      <div class="page-header-actions">
        <span class="state-tag ${healthyCount === nodes.length ? 'state-real' : healthyCount >= 2 ? 'state-empty' : 'state-error'}">${healthyCount}/${nodes.length} HEALTHY</span>
        <button type="button" class="button button-primary" id="nodes-repair-btn">⚡ Heal &amp; Rebalance</button>
      </div>
    </div>

    <div class="quorum-bar">
      ${nodes.map((n, i) => `<div class="quorum-segment ${n.status === 'healthy' ? 'active' : 'down'}" data-node="${i + 1}"></div>`).join('')}
      <span class="quorum-label">QUORUM INTEGRITY (${healthyCount >= 2 ? 'ACTIVE' : 'LOST'})</span>
    </div>

    <div class="nodes-container">
      ${nodes.map((node, idx) => {
        const isOnline = node.status === 'healthy';
        const [c1, c2] = glowColors[idx % glowColors.length];
        const usagePercent = node.capacityBytes > 0 ? (node.usedBytes / node.capacityBytes) * 100 : 0;
        const usagePercentLabel = formatUsagePercent(usagePercent);
        return `
          <article class="node-card ${isOnline ? '' : 'offline'}" style="--glow-1:${c1};--glow-2:${c2};">
            <div class="node-scanline" aria-hidden="true"></div>
            <div class="node-card-header">
              <div class="node-avatar ${isOnline ? 'online' : 'offline'}">
                <span class="avatar-ring"></span>
                <span class="avatar-core">${idx + 1}</span>
              </div>
              <div class="node-title-group">
                <h3>${escapeHtml(node.name)}</h3>
                <small>${escapeHtml(node.endpoint)}</small>
              </div>
              <span class="node-pill ${isOnline ? 'online' : 'offline'}">
                <span class="pill-dot"></span>${isOnline ? 'ONLINE' : 'OFFLINE'}
              </span>
            </div>
            <div class="node-usage-arc">
              <svg viewBox="0 0 80 80" class="arc-svg" aria-hidden="true">
                <circle cx="40" cy="40" r="34" class="arc-track"/>
                <circle cx="40" cy="40" r="34" class="arc-fill" style="--pct:${usagePercent};" />
              </svg>
              <span class="arc-label">${usagePercentLabel}</span>
              <small class="arc-caption">CAPACITY</small>
            </div>
            <div class="node-metrics-grid">
              <div class="node-metric-item"><span>CPU</span><strong>${escapeHtml(node.cpu || '0.2%')}</strong><div class="metric-bar"><div class="metric-bar-fill" style="width:${parseFloat(node.cpu || '0.2')}%;"></div></div></div>
              <div class="node-metric-item"><span>MEM</span><strong>${escapeHtml(node.memory || '1.1%')}</strong><div class="metric-bar"><div class="metric-bar-fill" style="width:${parseFloat(node.memory || '1.1')}%;"></div></div></div>
              <div class="node-metric-item"><span>USED</span><strong>${escapeHtml(node.usedCapacity || '0 B')}</strong></div>
              <div class="node-metric-item"><span>REPLICAS</span><strong>${node.replicaCount || 0} obj</strong></div>
            </div>
            <div class="node-card-actions">
              <button type="button" class="btn-node-toggle ${isOnline ? 'btn-fail' : 'btn-restore'}" data-node-id="${escapeHtml(node.id)}">
                ${isOnline ? '⚡ Simulate Outage' : '✔ Restore Node'}
              </button>
            </div>
          </article>
        `;
      }).join('')}
    </div>
  `;

  main.querySelectorAll('.btn-node-toggle').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Updating state...';
      try {
        const res = await apiRequest(`/nodes/${encodeURIComponent(btn.dataset.nodeId)}/toggle`, { method: 'POST' });
        showToast(`${res.node.name} is now ${res.node.status.toUpperCase()}`, res.node.status === 'healthy' ? 'success' : 'warning');
        await refreshCurrentRoleData();
        renderAdminStorageNodes(main);
      } catch (err) {
        showToast(err.message, 'error');
        btn.disabled = false;
      }
    });
  });

  document.getElementById('nodes-repair-btn')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Healing...';
    try {
      const res = await apiRequest('/nodes/repair', { method: 'POST' });
      showToast(res.message || res.summary || 'Cluster repaired.', 'success');
      await refreshCurrentRoleData();
      renderAdminStorageNodes(main);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Heal & Rebalance';
    }
  });
}

function renderAdminStorageManagement(main) {
  const d = state.adminDashboard || {};
  const nodes = d.nodes || [];
  const integrity = d.integrity || { status: 'not-checked', totalObjects: 0, passed: 0, failed: 0 };
  const recovery = d.recovery || { status: 'healthy', healthyNodes: 4, totalNodes: 4, events: [], detail: '' };
  const totalUsed = nodes.reduce((acc, n) => acc + (n.usedBytes || 0), 0);
  const totalCap = nodes.reduce((acc, n) => acc + (n.capacityBytes || 0), 0);
  const pct = totalCap > 0 ? (totalUsed / totalCap) * 100 : 0;

  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">DATA PROTECTION &amp; CAPACITY</p>
        <h1>Storage Management</h1>
        <p>Cluster capacity, replication topology, self-healing pipeline, and SHA-256 integrity verification.</p>
      </div>
    </div>

    <div class="dash-grid-2">
      <article class="panel detail-panel capacity-panel">
        <div class="panel-heading">
          <div><p class="eyebrow">CAPACITY</p><h3>Storage volume usage</h3></div>
          <span class="state-tag state-real">${formatUsagePercent(pct)} USED</span>
        </div>
        <div class="usage-visual">
          <div class="usage-ring" style="--usage-percent:${Math.min(100, Math.max(0, pct))}%;"><span>${formatUsagePercent(pct)}</span></div>
          <div class="usage-summary">
            <strong>Distributed storage mesh</strong>
            <p>Combined capacity of ${nodes.length} nodes.</p>
            <span class="muted-label">Used <b>${escapeHtml(d.overview?.usedStorage || '0 B')}</b></span>
            <span class="muted-label">Available <b>${escapeHtml(d.overview?.availableStorage || '400.0 GB')}</b></span>
          </div>
        </div>
      </article>

      <article class="panel dash-card">
        <div class="panel-heading" style="margin-bottom:14px;">
          <div><p class="eyebrow">REPLICATION TOPOLOGY</p><h3>Cluster map</h3></div>
          <span class="state-tag ${recovery.status === 'healthy' ? 'state-real' : 'state-error'}">${recovery.healthyNodes}/${recovery.totalNodes} ONLINE</span>
        </div>
        <div class="topology" style="grid-template-columns:repeat(2,1fr);gap:10px;">
          ${nodes.map(node => `
            <div class="topology-node ${node.status === 'healthy' ? '' : 'offline'}" style="opacity:${node.status === 'healthy' ? '1' : '0.55'};">
              <span class="topology-icon" style="color:${node.status === 'healthy' ? '#65e4bc' : '#ef4444'};">▦</span>
              <strong>${escapeHtml(node.name)}</strong>
              <small style="color:${node.status === 'healthy' ? '#6ee7b7' : '#f87171'};">${escapeHtml(node.status.toUpperCase())}</small>
              <small>${node.replicaCount || 0} replicas</small>
            </div>
          `).join('')}
        </div>
      </article>
    </div>

    <article class="panel integrity-panel" style="margin-bottom:20px;">
      <div class="dash-card-header">
        <div>
          <p class="eyebrow">VERIFICATION &amp; CHECKSUMS</p>
          <h3>Data Integrity &amp; Auto-Repair</h3>
        </div>
        <span class="state-tag ${integrity.failed ? 'state-error' : integrity.status === 'not-checked' ? 'state-empty' : 'state-real'}">
          ${integrity.failed ? `${integrity.failed} CORRUPTION(S)` : integrity.status === 'not-checked' ? 'NOT CHECKED' : 'ALL VERIFIED'}
        </span>
      </div>
      <div class="integrity-overview">
        <div class="integrity-stat"><span>Verified objects</span><strong>${integrity.passed || 0}/${integrity.totalObjects || 0}</strong></div>
        <div class="integrity-stat"><span>Status</span><strong class="small-value">${integrity.failed ? 'Issues found' : integrity.status === 'not-checked' ? 'Ready to scan' : 'All verified'}</strong></div>
        <div class="integrity-stat"><span>Corruption</span><strong class="small-value">${integrity.failed ? `${integrity.failed} damaged` : 'Zero mismatches'}</strong></div>
        <div class="integrity-stat"><span>Algorithm</span><strong class="small-value">SHA-256 / MD5</strong></div>
      </div>
      <div class="verification-controls">
        <button type="button" class="button button-primary" id="mgmt-verify-btn">Run Integrity Check</button>
        <button type="button" class="button button-secondary" id="mgmt-repair-btn">Auto-Repair Replicas</button>
      </div>
      <p style="margin:12px 0 0;color:#94a3b8;font-size:12.5px;">${escapeHtml(integrity.detail || 'Run an integrity check to verify replicas across nodes.')}</p>
      ${integrity.details?.length ? `
        <div class="integrity-breakdown">
          ${integrity.details.map(item => `
            <div class="integrity-item-row">
              <span><strong>${escapeHtml(item.name)}</strong></span>
              <span style="color:${item.status === 'verified' ? '#10b981' : '#ef4444'};font-weight:700;">
                ${item.status === 'verified' ? '✔ VERIFIED' : '✖ MISMATCH / DAMAGED'}
              </span>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </article>

    <article class="panel dash-card">
      <div class="dash-card-header"><h3>Observed Node Recovery Events</h3></div>
      ${(recovery.events || []).length ? `
        <div class="table-scroll">
          <table class="modern-table">
            <thead><tr><th>Time</th><th>Type</th><th>Status</th><th>Message</th></tr></thead>
            <tbody>
              ${recovery.events.map(ev => `
                <tr>
                  <td>${formatTimeOnly(ev.time)}</td>
                  <td>${escapeHtml(ev.type)}</td>
                  <td><span class="state-tag ${ev.status === 'ok' ? 'state-real' : 'state-error'}">${escapeHtml((ev.status || '').toUpperCase())}</span></td>
                  <td>${escapeHtml(ev.message)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="empty-state"><strong>No node health changes observed</strong><p>${escapeHtml(recovery.detail)}</p></div>`}
    </article>
  `;

  document.getElementById('mgmt-verify-btn')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Verifying SHA-256...';
    try {
      const res = await apiRequest('/integrity/verify', { method: 'POST' });
      showToast(res.failed ? `Detected ${res.failed} corrupted object(s)!` : 'All object replicas verified intact!', res.failed ? 'error' : 'success');
      await refreshCurrentRoleData();
      renderAdminStorageManagement(main);
    } catch (err) { showToast(err.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = 'Run Integrity Check'; }
  });

  document.getElementById('mgmt-repair-btn')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Healing cluster...';
    try {
      const res = await apiRequest('/integrity/repair', { method: 'POST' });
      showToast(res.message || res.summary || 'Repair complete.', 'success');
      await refreshCurrentRoleData();
      renderAdminStorageManagement(main);
    } catch (err) { showToast(err.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = 'Auto-Repair Replicas'; }
  });
}

function renderAdminActivityHistory(main) {
  const events = state.adminDashboard?.activity || [];
  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">PERSISTENT AUDIT TRAIL</p>
        <h1>Activity History</h1>
        <p>Permanent backend log of registrations, logins, uploads, approvals, declines, node toggles, and repairs.</p>
      </div>
    </div>

    <div class="panel dash-card">
      ${events.length ? `
        <div class="table-scroll">
          <table class="modern-table">
            <thead><tr><th>Timestamp</th><th>Event Type</th><th>Status</th><th>Actor</th><th>Message</th></tr></thead>
            <tbody>
              ${events.map(ev => `
                <tr>
                  <td style="white-space:nowrap;">${formatDateTime(ev.time)}</td>
                  <td><strong>${escapeHtml(ev.type)}</strong></td>
                  <td><span class="state-tag ${ev.status === 'ok' ? 'state-real' : ev.status === 'warning' ? 'state-empty' : 'state-error'}">${escapeHtml((ev.status || 'info').toUpperCase())}</span></td>
                  <td>${escapeHtml(ev.actorName || 'System')}</td>
                  <td>${escapeHtml(ev.message)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="empty-state"><strong>No events recorded yet</strong><p>Operational events persist across server restarts.</p></div>`}
    </div>
  `;
}

function renderAdminSettings(main) {
  const s = state.adminSettings || { allowRegistration: true, requireApproval: true, maxUploadMb: 100, replicationFactor: 3 };
  main.innerHTML = `
    <div class="page-header">
      <div>
        <p class="eyebrow">CONFIGURATION</p>
        <h1>Dashboard Settings</h1>
        <p>Changes are persisted in the backend database and enforced immediately across all users.</p>
      </div>
    </div>

    <div class="panel dash-card">
      <form id="admin-settings-form" class="settings-form">
        <label class="toggle-row">
          <div>
            <strong>Allow New User Registrations</strong>
            <small>When disabled, new visitors cannot create regular user accounts.</small>
          </div>
          <input type="checkbox" class="switch" id="set-allow-reg" ${s.allowRegistration ? 'checked' : ''}>
        </label>
        <label class="toggle-row">
          <div>
            <strong>Require Administrator Approval for Uploads</strong>
            <small>Regular user uploads remain private and pending until accepted.</small>
          </div>
          <input type="checkbox" class="switch" id="set-require-approval" checked disabled>
        </label>
        <label class="field">
          <span>Maximum Upload Size (MB, 1–100)</span>
          <input type="number" id="set-max-upload" min="1" max="100" value="${Number(s.maxUploadMb) || 100}">
        </label>
        <label class="field">
          <span>Distributed Replication Factor (1–4 nodes)</span>
          <input type="number" id="set-replication" min="1" max="4" value="${Number(s.replicationFactor) || 3}">
        </label>
        <div>
          <button type="submit" class="button button-primary" id="save-settings-btn">Save Settings</button>
        </div>
      </form>
    </div>
  `;

  document.getElementById('admin-settings-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = document.getElementById('save-settings-btn');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const res = await apiRequest('/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          allowRegistration: document.getElementById('set-allow-reg').checked,
          requireApproval: true,
          maxUploadMb: Number(document.getElementById('set-max-upload').value),
          replicationFactor: Number(document.getElementById('set-replication').value)
        })
      });
      state.adminSettings = res.settings;
      showToast('Settings saved to backend database.', 'success');
      await refreshCurrentRoleData();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Settings';
    }
  });
}

// =========================================================================
// COMMON EVENT BINDERS
// =========================================================================
function bindGotoButtons(container) {
  container.querySelectorAll('[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeView = btn.dataset.goto;
      renderSidebar();
      renderCurrentView();
    });
  });
}

function bindSharedDownloadButtons(container) {
  container.querySelectorAll('[data-download-obj]').forEach(btn => {
    btn.addEventListener('click', () => {
      downloadFile(`/objects/${encodeURIComponent(btn.dataset.downloadObj)}/download`, btn.dataset.downloadName || btn.dataset.downloadObj);
    });
  });
}

// Mobile Sidebar Drawer
const sidebar = document.getElementById('sidebar');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
function openMobileSidebar() {
  sidebar.classList.add('open');
  sidebarBackdrop.hidden = false;
}
function closeMobileSidebar() {
  sidebar.classList.remove('open');
  sidebarBackdrop.hidden = true;
}
document.getElementById('mobile-menu-btn')?.addEventListener('click', openMobileSidebar);
document.getElementById('mobile-close-btn')?.addEventListener('click', closeMobileSidebar);
sidebarBackdrop?.addEventListener('click', closeMobileSidebar);

document.getElementById('sidebar-logout-btn')?.addEventListener('click', handleLogout);
document.getElementById('topbar-logout-btn')?.addEventListener('click', handleLogout);
document.getElementById('brand-home-link')?.addEventListener('click', e => {
  e.preventDefault();
  state.activeView = 'overview';
  renderSidebar();
  renderCurrentView();
});

document.getElementById('quick-repair-btn')?.addEventListener('click', async e => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Healing...';
  try {
    const res = await apiRequest('/nodes/repair', { method: 'POST' });
    showToast(res.message || res.summary || 'Cluster healed!', 'success');
    await refreshCurrentRoleData();
    renderCurrentView();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '⚡ Heal & Rebalance';
  }
});

// =========================================================================
// APP BOOTSTRAP
// =========================================================================
async function bootstrap() {
  state.adminInviteToken = new URLSearchParams(location.search).get('adminInvite');
  if (state.adminInviteToken) {
    showAuthScreen('invite');
    return;
  }
  if (DEMO_AUTH_MODE) {
    resetDemoAuthentication();
    return;
  }
  try {
    const resp = await fetch(`${API_BASE}/auth/me`, { credentials: 'include' });
    if (resp.ok) {
      const me = await resp.json();
      if (me?.user) {
        state.user = me.user;
        state.unreadCount = me.unreadNotifications || 0;
        await enterDashboard();
        return;
      }
    }
  } catch {
    clearSession();
  }
  showAuthScreen('login');
}

bootstrap();
