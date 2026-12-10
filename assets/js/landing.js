// CSCS Prep — landing page interactions and lead form.

(function () {
  var SUBMIT_LABEL = 'Book my free call';
  var NAME_ERROR = 'Please enter your name (2-100 characters).';
  var PHONE_ERROR = 'Please enter a 10-digit WhatsApp number.';
  var CHECK_ERROR = 'Please check your name and WhatsApp number.';
  var GENERIC_ERROR = 'Something went wrong. Please try again.';

  var nav = document.getElementById('siteNav');
  var formModal = document.getElementById('formModal');
  var formModalClose = document.getElementById('formModalClose');
  var leadForm = document.getElementById('leadForm');
  var leadName = document.getElementById('lead-name');
  var leadPhone = document.getElementById('lead-phone');
  var leadWebsite = document.getElementById('lead-website');
  var leadError = document.getElementById('lead-error');
  var leadSubmit = document.getElementById('lead-submit');
  var videoModal = document.getElementById('videoModal');
  var videoFrame = document.getElementById('videoFrame');
  var videoModalClose = document.getElementById('videoModalClose');

  var formOpener = null;
  var isSubmitting = false;

  function isFormOpen() {
    return formModal && formModal.classList.contains('active');
  }

  function isVideoOpen() {
    return videoModal && videoModal.classList.contains('active');
  }

  function lockScroll() {
    document.body.style.overflow = 'hidden';
  }

  function unlockScroll() {
    if (!isFormOpen() && !isVideoOpen()) {
      document.body.style.overflow = '';
    }
  }

  function showLeadError(message) {
    if (!leadError) return;
    leadError.textContent = message;
    leadError.hidden = false;
  }

  function clearLeadError() {
    if (!leadError) return;
    leadError.textContent = '';
    leadError.hidden = true;
  }

  function isIndianMobile(raw) {
    var stripped = String(raw || '').replace(/[\s()[\]{}–—-]/g, '');
    var digits;
    if (stripped.charAt(0) === '+') {
      if (stripped.slice(0, 3) !== '+91') return false;
      digits = stripped.slice(3);
    } else if (stripped.slice(0, 2) === '91' && stripped.length === 12) {
      digits = stripped.slice(2);
    } else if (stripped.charAt(0) === '0') {
      digits = stripped.slice(1);
    } else {
      digits = stripped;
    }
    return /^[6-9]\d{9}$/.test(digits);
  }

  function focusableIn(root) {
    if (!root) return [];
    var nodes = root.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    return Array.prototype.filter.call(nodes, function (el) {
      if (el.closest('.hp-field')) return false;
      return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
    });
  }

  function trapTab(event, root) {
    if (event.key !== 'Tab' || !root) return;
    var items = focusableIn(root);
    if (!items.length) {
      event.preventDefault();
      return;
    }
    var first = items[0];
    var last = items[items.length - 1];
    var active = document.activeElement;
    if (!root.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function openFormModal(opener) {
    if (!formModal) return;
    formOpener = opener || document.activeElement;
    formModal.classList.add('active');
    formModal.setAttribute('aria-hidden', 'false');
    lockScroll();
    if (leadName) leadName.focus();
  }

  function closeFormModal() {
    if (!formModal || !isFormOpen()) return;
    formModal.classList.remove('active');
    formModal.setAttribute('aria-hidden', 'true');
    unlockScroll();
    if (formOpener && typeof formOpener.focus === 'function') {
      formOpener.focus();
    }
    formOpener = null;
  }

  function setSubmitLoading(loading) {
    isSubmitting = loading;
    if (!leadSubmit) return;
    leadSubmit.disabled = loading;
    leadSubmit.textContent = loading ? 'Sending...' : SUBMIT_LABEL;
  }

  function utmValue(key) {
    if (!window.CSCS_UTM || typeof window.CSCS_UTM.get !== 'function') return '';
    var stored = window.CSCS_UTM.get() || {};
    return typeof stored[key] === 'string' ? stored[key] : '';
  }

  async function submitLead(event) {
    event.preventDefault();
    if (isSubmitting) return;
    clearLeadError();

    var name = leadName ? leadName.value.trim() : '';
    var phone = leadPhone ? leadPhone.value.trim() : '';

    if (name.length < 2 || name.length > 100) {
      showLeadError(NAME_ERROR);
      if (leadName) leadName.focus();
      return;
    }
    if (!isIndianMobile(phone)) {
      showLeadError(PHONE_ERROR);
      if (leadPhone) leadPhone.focus();
      return;
    }

    if (typeof CSCS_CONFIG === 'undefined' || !CSCS_CONFIG.krayaLeadEndpoint) {
      showLeadError(GENERIC_ERROR);
      return;
    }

    setSubmitLoading(true);

    try {
      var res = await fetch(CSCS_CONFIG.krayaLeadEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          form: 'landing',
          name: name,
          phone: phone,
          course: 'CSCS',
          utm_source: utmValue('utm_source'),
          utm_medium: utmValue('utm_medium'),
          utm_campaign: utmValue('utm_campaign'),
          landing_page: window.location.pathname,
          website: leadWebsite ? leadWebsite.value : '',
        }),
      });

      var data = null;
      try {
        data = await res.json();
      } catch (err) {
        data = null;
      }

      if (res.status === 200 && data && data.ok === true) {
        window.location.href = '/clarity-call';
        return;
      }

      showLeadError(res.status === 400 ? CHECK_ERROR : GENERIC_ERROR);
      setSubmitLoading(false);
    } catch (err) {
      showLeadError(GENERIC_ERROR);
      setSubmitLoading(false);
    }
  }

  document.querySelectorAll('[data-open-form]').forEach(function (button) {
    button.addEventListener('click', function () {
      openFormModal(button);
    });
  });

  if (formModalClose) {
    formModalClose.addEventListener('click', closeFormModal);
  }
  if (formModal) {
    formModal.addEventListener('click', function (event) {
      if (event.target === formModal) closeFormModal();
    });
  }
  if (leadForm) {
    leadForm.addEventListener('submit', submitLead);
  }
  if (leadName) leadName.addEventListener('input', clearLeadError);
  if (leadPhone) leadPhone.addEventListener('input', clearLeadError);

  window.addEventListener('scroll', function () {
    if (!nav) return;
    if (window.scrollY > 8) nav.classList.add('scrolled');
    else nav.classList.remove('scrolled');
  });

  (function () {
    var stickyCta = document.getElementById('stickyCta');
    var heroSection = document.getElementById('heroSection');
    if (!stickyCta || !heroSection) return;
    function toggleStickyCta() {
      var threshold = heroSection.offsetTop + heroSection.offsetHeight;
      if (window.scrollY > threshold) stickyCta.classList.add('visible');
      else stickyCta.classList.remove('visible');
    }
    window.addEventListener('scroll', toggleStickyCta, { passive: true });
    window.addEventListener('resize', toggleStickyCta);
    toggleStickyCta();
  })();

  document.querySelectorAll('.faq-item').forEach(function (item) {
    var question = item.querySelector('.faq-q');
    var answer = item.querySelector('.faq-a');
    if (!question || !answer) return;
    question.addEventListener('click', function () {
      var isOpen = item.classList.contains('open');
      document.querySelectorAll('.faq-item.open').forEach(function (openItem) {
        if (openItem === item) return;
        openItem.classList.remove('open');
        var openAnswer = openItem.querySelector('.faq-a');
        var openQuestion = openItem.querySelector('.faq-q');
        if (openAnswer) openAnswer.style.maxHeight = null;
        if (openQuestion) openQuestion.setAttribute('aria-expanded', 'false');
      });
      if (isOpen) {
        item.classList.remove('open');
        answer.style.maxHeight = null;
        question.setAttribute('aria-expanded', 'false');
      } else {
        item.classList.add('open');
        answer.style.maxHeight = answer.scrollHeight + 'px';
        question.setAttribute('aria-expanded', 'true');
      }
    });
  });

  (function () {
    var statEls = document.querySelectorAll('.stat-num');
    var counted = false;
    function animateStats() {
      if (counted) return;
      counted = true;
      statEls.forEach(function (el) {
        var target = parseInt(el.getAttribute('data-count'), 10);
        var suffix = el.getAttribute('data-suffix') || '';
        var startTime = null;
        function step(ts) {
          if (!startTime) startTime = ts;
          var progress = Math.min((ts - startTime) / 1200, 1);
          var current = Math.floor(progress * target);
          el.textContent = current.toLocaleString() + suffix;
          if (progress < 1) requestAnimationFrame(step);
          else el.textContent = target.toLocaleString() + suffix;
        }
        requestAnimationFrame(step);
      });
    }
    var statsSection = document.querySelector('.stats');
    if (!statsSection) return;
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            animateStats();
            io.disconnect();
          }
        });
      }, { threshold: 0.4 });
      io.observe(statsSection);
    } else {
      animateStats();
    }
  })();

  function playVideo(videoId) {
    if (!videoModal || !videoFrame) return;
    videoFrame.src = 'https://www.youtube.com/embed/' + videoId + '?autoplay=1';
    videoModal.classList.add('active');
    videoModal.setAttribute('aria-hidden', 'false');
    lockScroll();
    if (videoModalClose) videoModalClose.focus();
  }

  function closeVideo() {
    if (!videoModal || !videoFrame || !isVideoOpen()) return;
    videoModal.classList.remove('active');
    videoModal.setAttribute('aria-hidden', 'true');
    videoFrame.src = '';
    unlockScroll();
  }

  document.querySelectorAll('[data-video]').forEach(function (el) {
    function open() {
      playVideo(el.getAttribute('data-video'));
    }
    el.addEventListener('click', open);
    if (el.classList.contains('video-thumb')) {
      el.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      });
    }
  });

  if (videoModalClose) videoModalClose.addEventListener('click', closeVideo);
  if (videoModal) {
    videoModal.addEventListener('click', function (event) {
      if (event.target === videoModal) closeVideo();
    });
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      if (isFormOpen()) {
        event.preventDefault();
        closeFormModal();
        return;
      }
      if (isVideoOpen()) {
        event.preventDefault();
        closeVideo();
      }
      return;
    }
    if (event.key === 'Tab') {
      if (isFormOpen()) trapTab(event, formModal);
      else if (isVideoOpen()) trapTab(event, videoModal);
    }
  });

  (function () {
    var root = document.getElementById('coachCarousel');
    if (!root) return;
    var wrap = root.querySelector('.carousel-track-wrap');
    var dotsWrap = root.querySelector('.carousel-dots');
    var prevBtn = root.querySelector('.carousel-arrow.prev');
    var nextBtn = root.querySelector('.carousel-arrow.next');
    var index = 0;
    var timer = null;

    wrap.querySelectorAll('.slide img').forEach(function (img) {
      img.addEventListener('error', function () {
        var slide = img.closest('.slide');
        if (slide) slide.setAttribute('data-broken', '1');
      });
    });

    function getSlides() {
      return Array.prototype.filter.call(wrap.querySelectorAll('.slide'), function (slide) {
        return slide.getAttribute('data-broken') !== '1';
      });
    }

    function buildDots() {
      var slides = getSlides();
      dotsWrap.innerHTML = '';
      slides.forEach(function (slide, i) {
        var dot = document.createElement('button');
        dot.className = 'carousel-dot' + (i === 0 ? ' active' : '');
        dot.type = 'button';
        dot.setAttribute('aria-label', 'Go to photo ' + (i + 1));
        dot.addEventListener('click', function () {
          goTo(i);
          resetTimer();
        });
        dotsWrap.appendChild(dot);
      });
    }

    function render() {
      var slides = getSlides();
      Array.prototype.forEach.call(wrap.querySelectorAll('.slide'), function (slide) {
        slide.classList.remove('active');
      });
      if (!slides.length) return;
      index = ((index % slides.length) + slides.length) % slides.length;
      slides[index].classList.add('active');
      var dots = dotsWrap.querySelectorAll('.carousel-dot');
      Array.prototype.forEach.call(dots, function (dot, i) {
        dot.classList.toggle('active', i === index);
      });
    }

    function goTo(i) {
      index = i;
      render();
    }
    function next() {
      index += 1;
      render();
    }
    function prev() {
      index -= 1;
      render();
    }
    function resetTimer() {
      if (timer) clearInterval(timer);
      timer = setInterval(next, 4000);
    }

    prevBtn.addEventListener('click', function () {
      prev();
      resetTimer();
    });
    nextBtn.addEventListener('click', function () {
      next();
      resetTimer();
    });
    root.addEventListener('mouseenter', function () {
      if (timer) clearInterval(timer);
    });
    root.addEventListener('mouseleave', resetTimer);

    window.setTimeout(function () {
      buildDots();
      render();
      resetTimer();
    }, 900);
  })();
})();
