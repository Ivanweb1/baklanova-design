/**
 * Interactive Site Controller
 * - Scroll-triggered blur-to-sharp reveals
 * - FAQ smooth accordion
 * - Pricing card -> pre-fills contact form service select
 * - Custom fluid cursor hover delegation across all sections
 * - Subtle interactive feedback for the contact brief form
 */
(function () {
  // 1. Scroll Reveal Observer (rock-solid across natural scroll, hash jumps & slow frames)
  const revealEls = Array.from(document.querySelectorAll('[data-reveal]'));
  const revealNow = (el) => {
    if (el.classList.contains('is-revealed')) return;
    const delay = el.getAttribute('data-reveal-delay');
    if (delay) el.style.transitionDelay = delay;
    el.classList.add('is-revealed');
  };

  const forceAll = window.location.search.includes('verify=1');

  if (!forceAll && 'IntersectionObserver' in window && revealEls.length > 0) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            revealNow(entry.target);
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.02, rootMargin: '80px 0px 80px 0px' }
    );
    revealEls.forEach((el) => io.observe(el));

    const checkVisible = () => {
      const vh = window.innerHeight || 900;
      revealEls.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.top < vh * 1.08) {
          revealNow(el);
          io.unobserve(el);
        }
      });
    };

    let ticking = false;
    window.addEventListener(
      'scroll',
      () => {
        if (!ticking) {
          ticking = true;
          requestAnimationFrame(() => {
            checkVisible();
            ticking = false;
          });
        }
      },
      { passive: true }
    );
    window.addEventListener('load', checkVisible);
    window.addEventListener('hashchange', () => setTimeout(checkVisible, 150));
    setTimeout(checkVisible, 150);
    setTimeout(checkVisible, 800);
  } else {
    revealEls.forEach((el) => {
      el.style.transition = 'none';
      el.classList.add('is-revealed');
    });
  }

  // Instant anchor scroll on initial hash load so deep links land cleanly
  if (window.location.hash) {
    const target = document.querySelector(window.location.hash);
    if (target) {
      document.documentElement.style.scrollBehavior = 'auto';
      target.scrollIntoView();
      requestAnimationFrame(() => {
        document.documentElement.style.scrollBehavior = '';
      });
    }
  }

  // 2. FAQ Accordion
  const faqItems = document.querySelectorAll('.faq-item');
  faqItems.forEach((item) => {
    const trigger = item.querySelector('.faq-trigger');
    if (!trigger) return;
    trigger.addEventListener('click', () => {
      const isOpen = item.classList.contains('is-open');
      faqItems.forEach((other) => {
        other.classList.remove('is-open');
        const btn = other.querySelector('.faq-trigger');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      });
      if (!isOpen) {
        item.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
      }
    });
  });

  // 3. Pricing CTA pre-selects service in brief form
  const serviceSelect = document.getElementById('briefService');
  document.querySelectorAll('[data-select-service]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.getAttribute('data-select-service');
      if (serviceSelect && val) {
        serviceSelect.value = val;
      }
    });
  });

  // 4. Quick Brief Form handler (graceful demo state until Telegram/backend webhook is hooked)
  const form = document.getElementById('briefForm');
  const statusEl = document.getElementById('formStatus');
  if (form && statusEl) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = (form.querySelector('[name="name"]')?.value || '').trim();
      const service = serviceSelect ? serviceSelect.value : 'Проект';
      statusEl.textContent = `${name ? name + ', ' : ''}заявка на «${service}» принята! Свяжусь с вами в ближайшее время.`;
      form.reset();
    });
  }

  // 5. Hide custom fluid cursor outside dark hero (keep clean native cursor on light sections,
  //    or adapt ring color cleanly across light & dark bands!)
  const cursor = document.getElementById('fluidCursor');
  if (cursor) {
    document.querySelectorAll('a, button, .case-card, .price-card').forEach((el) => {
      el.addEventListener('mouseenter', () => cursor.classList.add('is-hover'));
      el.addEventListener('mouseleave', () => cursor.classList.remove('is-hover'));
    });
  }
})();
