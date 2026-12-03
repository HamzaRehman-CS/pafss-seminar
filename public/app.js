/**
 * USHER'S SOCIETY — PAF-IAST OPEN DAY 2026 REGISTRATION CLIENT
 */

document.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSuccessModal();
  });

  const modal = document.getElementById('success-modal');
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeSuccessModal();
    });
  }
});

function showFormError(msg) {
  const banner = document.getElementById('form-error-banner');
  if (!banner) return;
  banner.textContent = msg;
  banner.style.display = 'block';
  banner.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function clearFormError() {
  const banner = document.getElementById('form-error-banner');
  if (banner) {
    banner.textContent = '';
    banner.style.display = 'none';
  }
}

async function handleUsherSubmit(event) {
  event.preventDefault();
  clearFormError();

  const fullName = document.getElementById('input-name').value.trim();
  const universityId = document.getElementById('input-univ-id').value.trim().toUpperCase();
  const genderEl = document.querySelector('input[name="gender"]:checked');
  const gender = genderEl ? genderEl.value : '';
  const phone = document.getElementById('input-phone').value.trim();
  const email = document.getElementById('input-email').value.trim();
  const program = document.getElementById('input-program').value.trim();
  const semester = document.getElementById('input-semester').value;
  const city = document.getElementById('input-city').value.trim();
  const confirmedAvailability = document.getElementById('input-confirm').checked;

  // Clean client-side validation
  if (!fullName) return showFormError('Please enter your Full Name.');
  if (!universityId) return showFormError('Please enter your University Registration ID (e.g., B24F1111CS111).');
  if (!gender) return showFormError('Please select your Gender (Male or Female).');

  const phoneDigits = phone.replace(/\D/g, '');
  if (phoneDigits.length < 10 || phoneDigits.length > 15) {
    return showFormError('Please enter a valid 11-digit phone number (e.g., 03111111111).');
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return showFormError('Please enter a valid Email Address.');
  }
  if (!city) return showFormError('Please enter your City.');
  if (!program) return showFormError('Please enter your academic Program (e.g., BS Computer Science).');
  if (!semester) return showFormError('Please select your current Semester.');
  if (!confirmedAvailability) {
    return showFormError('Please check the confirmation box confirming your availability on Thursday, 10th December 2026.');
  }

  const submitBtn = document.getElementById('btn-submit-form');
  const submitLabel = document.getElementById('submit-btn-label');

  if (submitBtn) submitBtn.disabled = true;
  if (submitLabel) submitLabel.textContent = 'Submitting Application...';

  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName,
        universityId,
        gender,
        phone,
        email,
        program,
        semester,
        city,
        confirmedAvailability
      })
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Could not submit registration. Please check your details.');
    }

    document.getElementById('usher-registration-form').reset();
    showSuccessModal(data.registration);
  } catch (err) {
    showFormError(err.message || 'Network error while submitting registration. Please try again.');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
    if (submitLabel) submitLabel.textContent = 'Submit Registration';
  }
}

function showSuccessModal(reg) {
  const modal = document.getElementById('success-modal');
  const summary = document.getElementById('success-summary');
  if (!modal || !summary || !reg) return;

  summary.textContent = '';

  const rows = [
    ['Applicant', reg.fullName],
    ['University ID', reg.universityId],
    ['Gender', reg.gender],
    ['Phone (WhatsApp)', reg.phone],
    ['Program & Semester', `${reg.program} • ${reg.semester}`]
  ];

  rows.forEach(([label, value]) => {
    const line = document.createElement('div');
    line.style.display = 'flex';
    line.style.justifyContent = 'space-between';
    line.style.alignItems = 'center';
    line.style.gap = '10px';

    const labelEl = document.createElement('span');
    labelEl.style.color = 'var(--text-muted)';
    labelEl.style.fontWeight = '500';
    labelEl.textContent = label + ':';

    const valEl = document.createElement('strong');
    valEl.textContent = value;

    line.appendChild(labelEl);
    line.appendChild(valEl);
    summary.appendChild(line);
  });

  modal.classList.add('open');
}

function closeSuccessModal() {
  const modal = document.getElementById('success-modal');
  if (modal) modal.classList.remove('open');
}
