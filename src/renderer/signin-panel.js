'use strict';

(() => {
  const digits = (value) => value.replace(/\D/g, '').slice(0, 6);
  if (typeof module === 'object' && module.exports) { module.exports = { digits }; return; }

  const titles = {
    email: 'Sign in', password: 'Enter password', approve: 'Approve sign in request',
    options: 'Verify your identity', code: 'Enter code', stay: 'Stay signed in?',
    loncapa: 'Log in to LON-CAPA', failed: 'Sign-in stopped',
  };
  const stayBody = 'Do this to reduce the number of times you are asked to sign in.';

  function placeholder() {
    const { el } = window.tickets;
    const form = el('div', 'signin-placeholder');
    form.append(el('span', 'skeleton signin-placeholder-label'), el('span', 'skeleton signin-placeholder-field'),
      el('span', 'skeleton signin-placeholder-button'));
    return form;
  }

  // `school`: the saved Brightspace address, when the person is connecting and has to confirm their school first.
  function mount(container, { site, school, onDone = () => {}, onCancel = () => {} }) {
    const { el, icon } = window.tickets;
    const api = window.ots;
    const root = el('div', 'signin-panel');
    container.replaceChildren(root);
    let attempt;
    let disposed = false;
    let finished = false;
    let inWindow = false;
    let screen;
    let opening = 0;
    let latest = 0;
    let retryEmail = '';
    let retryUsername = '';
    const early = [];

    function button(label, style, action) {
      const node = el('button', style, label);
      node.type = action ? 'button' : 'submit';
      if (action) node.addEventListener('click', action);
      return node;
    }

    function field(label, type, autocomplete, value = '') {
      const wrapper = el('label', 'signin-field', label);
      const input = el('input', 'signin-input');
      input.type = type;
      input.autocomplete = autocomplete;
      input.value = value;
      input.required = true;
      wrapper.append(input);
      return { wrapper, input };
    }

    function check(label) {
      const wrapper = el('label', 'signin-check');
      const input = el('input');
      input.type = 'checkbox';
      wrapper.append(input, icon('check'), el('span', '', label));
      return { wrapper, input };
    }

    function alert(text = '') {
      const node = el('p', 'signin-error', text);
      node.setAttribute('role', 'alert');
      return node;
    }

    function codeField(invalid) {
      const wrapper = el('div', 'signin-code');
      const boxes = el('div', 'signin-boxes');
      boxes.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 6; i += 1) boxes.append(el('span', 'signin-digit'));
      const input = el('input');
      input.inputMode = 'numeric';
      input.autocomplete = 'one-time-code';
      input.pattern = '[0-9]{6}';
      input.required = true;
      input.setAttribute('aria-label', '6-digit code');
      const paint = () => {
        input.value = digits(input.value);
        [...boxes.children].forEach((box, i) => {
          box.textContent = input.value[i] || '';
          box.classList.toggle('signin-digit-active', i === Math.min(input.value.length, 5));
        });
      };
      input.addEventListener('input', paint);
      paint();
      if (invalid) input.setAttribute('aria-invalid', 'true');
      wrapper.append(boxes, input);
      return { wrapper, input };
    }

    function clearInputs() {
      for (const input of root.querySelectorAll('input[autocomplete="current-password"], input[autocomplete="one-time-code"]')) {
        input.value = '';
        input.dispatchEvent(new Event('input'));
      }
    }

    function close(cancelAttempt) {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      window.loading.cancel(root);
      if (screen) window.loading.cancel(screen);
      clearInputs();
      root.remove();
      if (cancelAttempt && !finished && (attempt || inWindow)) void api.signInCancel(site, inWindow ? undefined : attempt).catch(() => {});
    }

    function cancel() {
      if (disposed) return;
      close(true);
      onCancel();
    }

    function render(packet) {
      if (disposed) return;
      if (packet.step === 'done' || packet.step === 'cancelled') {
        finished = true;
        close(false);
        if (packet.step === 'done') onDone({ site });
        else onCancel();
        return;
      }

      const step = packet.step;
      const failedPassword = step === 'failed' && packet.field === 'password';
      const failedLoncapa = step === 'failed' && packet.field === 'loncapa';
      const failedCode = step === 'failed' && packet.field === 'code';
      const fieldStep = failedPassword ? 'password' : failedLoncapa ? 'loncapa' : failedCode ? 'code' : step;
      const next = el('section', 'signin-screen');
      const heading = el('h1', 'signin-title', packet.title || titles[fieldStep]);
      heading.tabIndex = -1;
      const back = button(step === 'email' ? 'Back' : 'Cancel', 'text-button signin-back', cancel);
      if (fieldStep === 'password' && packet.email) {
        back.textContent = `← ${packet.email}`;
        back.setAttribute('aria-label', `Cancel sign-in for ${packet.email}`);
      }
      next.append(back, heading);

      const actionError = alert();
      let sent = false;
      const send = async (answer) => {
        if (disposed || sent || packet.stepId !== latest) return;
        sent = true;
        const controls = [...next.querySelectorAll('form button, form input, .signin-action')];
        controls.forEach((control) => { control.disabled = true; });
        clearInputs();
        const finish = window.loading.begin(next, { placeholder, label: 'Loading next sign-in step' });
        try {
          const sentAnswer = api.signInAnswer({ site, attempt, stepId: packet.stepId, ...answer });
          delete answer.password;
          delete answer.value;
          if (await sentAnswer) return;
          if (disposed || packet.stepId !== latest) return;
          actionError.textContent = 'The sign-in page changed. Wait a moment and try again.';
        } catch {
          if (disposed || packet.stepId !== latest) return;
          actionError.textContent = 'Could not send your answer. Try again.';
        } finally {
          for (const key of ['password', 'value']) delete answer[key];
        }
        finish();
        sent = false;
        controls.forEach((control) => { control.disabled = false; });
      };

      const body = (copy) => el('p', 'signin-body', copy);
      if (fieldStep === 'approve') {
        const card = el('div', 'signin-approval');
        if (packet.number) card.append(el('span', 'signin-number', packet.number));
        const instructions = el('div', 'signin-approval-copy');
        instructions.append(el('span', '', packet.body || (packet.number
          ? 'Open your Authenticator app, and enter the number shown to sign in.'
          : 'Open your Authenticator app and approve the request.')));
        card.append(instructions);
        next.append(card);
        if (packet.number) next.append(el('p', 'signin-note', 'No numbers in your app? Make sure to upgrade to the latest version.'));
        if (packet.canSwitch) next.append(button("I can't use my Microsoft Authenticator app right now", 'signin-link signin-action', () => send({ switch: true })));
      } else if (fieldStep === 'options') {
        if (packet.body) next.append(body(packet.body));
        const list = el('div', 'signin-options');
        for (const option of packet.options) {
          const row = button('', 'signin-option signin-action', () => send({ choice: option.id }));
          const copy = el('span', 'signin-option-copy', option.label);
          if (option.hint) copy.append(el('span', 'signin-option-hint', option.hint));
          const arrow = el('span', 'signin-chevron');
          arrow.setAttribute('aria-hidden', 'true');
          row.append(copy, arrow);
          list.append(row);
        }
        next.append(list);
      } else if (fieldStep === 'stay') {
        const hide = check("Don't show this again");
        const actions = el('div', 'signin-actions');
        actions.append(
          button('No', 'chip-button signin-action', () => send({ value: 'no', hide: hide.input.checked })),
          button('Yes', 'ink-button signin-action', () => send({ value: 'yes', hide: hide.input.checked })),
        );
        next.append(body(packet.body || stayBody), hide.wrapper, actions);
      } else if (fieldStep === 'failed') {
        next.append(alert(packet.error || packet.message));
      } else {
        if (packet.body) next.append(body(packet.body));
        else if (fieldStep === 'code') next.append(body(packet.kind === 'sms'
          ? `We texted your phone${packet.hint ? ` ${packet.hint}` : ''}. Please enter the code to sign in.`
          : 'Enter the code displayed in the authenticator app on your mobile device'));
        if (packet.body && fieldStep === 'code' && packet.hint && !packet.body.includes(packet.hint)) {
          next.append(el('p', 'signin-note', packet.hint));
        }

        const form = el('form', 'signin-form');
        const group = el('div', `signin-fields${packet.error ? ' shake' : ''}`);
        const user = fieldStep === 'loncapa' && field('Username', 'text', 'username', retryUsername || packet.username);
        if (user) group.append(user.wrapper);
        const entry = fieldStep === 'code' ? codeField(packet.error) : field(
          fieldStep === 'email' ? 'Email, phone, or Skype' : 'Password',
          fieldStep === 'email' ? 'text' : 'password',
          fieldStep === 'email' ? 'username' : 'current-password',
          fieldStep === 'email' ? retryEmail : '',
        );
        if (fieldStep === 'email') entry.input.placeholder = 'macid@mcmaster.ca';
        if (fieldStep === 'password' && step !== 'failed') {
          const control = el('span', 'signin-password');
          const eye = button('', 'icon-button', () => {
            const visible = entry.input.type === 'password';
            entry.input.type = visible ? 'text' : 'password';
            eye.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
          });
          eye.setAttribute('aria-label', 'Show password');
          eye.append(icon('eye'));
          control.append(entry.wrapper, eye);
          entry.wrapper = control;
        }
        if (packet.error) entry.input.setAttribute('aria-invalid', 'true');
        group.append(entry.wrapper, alert(packet.error));
        form.append(group);
        if (step === 'failed') {
          entry.input.disabled = true;
          if (user) user.input.disabled = true;
        } else {
          const checkLabel = fieldStep === 'code' ? "Don't ask again for 30 days" : 'Remember password';
          const choice = fieldStep !== 'email' && check(checkLabel);
          if (choice) form.append(choice.wrapper);
          if (fieldStep === 'code' && packet.canSwitch) {
            form.append(button('Having trouble? Sign in another way', 'signin-link', () => send({ switch: true })));
          }
          form.append(button({ email: 'Next', password: 'Sign in', code: 'Verify', loncapa: 'Log in' }[fieldStep], 'ink-button'));
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            const value = entry.input.value;
            if (fieldStep === 'loncapa') void send({ username: user.input.value.trim(), password: value, remember: choice.input.checked });
            else if (fieldStep === 'password') void send({ value, remember: choice.input.checked });
            else if (fieldStep === 'code') void send({ value, trust: choice.input.checked });
            else if (value.trim()) void send({ value: value.trim() });
            else form.querySelector('.signin-error').textContent = 'Enter an email address, phone number, or Skype name.';
          });
        }
        next.append(form);
      }
      let retry;
      if (step === 'failed' && packet.recoverable) {
        retry = button('Try again', 'ink-button', () => {
          retryEmail = failedPassword ? packet.email || retryEmail : retryEmail;
          retryUsername = failedLoncapa ? packet.username || retryUsername : retryUsername;
          open();
        });
        next.append(retry);
      }
      if (packet.error && ['approve', 'options', 'stay'].includes(step)) next.append(alert(packet.error));
      next.append(actionError);
      actionError.classList.add('signin-action-error');
      const active = document.activeElement;
      const keepFocus = root.contains(active) || active === document.body;
      root.replaceChildren(next);
      screen = next;
      window.loading.enter([next], 'screen-in');
      if (keepFocus) (retry || heading).focus();
    }

    function receive(packet) {
      if (disposed || packet.site !== site) return;
      if (!attempt) { early.push(packet); return; }
      if (packet.attempt !== attempt || packet.stepId <= latest) return;
      latest = packet.stepId;
      window.loading.cancel(root);
      if (screen) window.loading.cancel(screen);
      clearInputs();
      render(packet);
    }

    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
    });
    const unsubscribe = api.onSignInStep(receive);

    function askSchool() {
      const next = el('section', 'signin-screen');
      const heading = el('h1', 'signin-title', 'Find your school');
      heading.tabIndex = -1;
      const form = el('form', 'signin-form');
      // No browser validation: the app checks the address with the school's server and says what is wrong.
      form.noValidate = true;
      const group = el('div', 'signin-fields');
      const entry = field('Brightspace address', 'text', 'url', school);
      entry.input.placeholder = 'learn.school.edu';
      entry.input.inputMode = 'url';
      entry.input.spellcheck = false;
      entry.input.autocapitalize = 'none';
      const problem = alert();
      group.append(entry.wrapper, problem);
      const submit = button('Next', 'ink-button');
      form.append(group, submit);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = entry.input.readOnly = true;
        problem.textContent = '';
        entry.input.removeAttribute('aria-invalid');
        try {
          await window.loading.during(submit, () => api.brightspaceSchool(entry.input.value), { label: 'Checking your school' });
          if (!disposed) open();
        } catch (error) {
          if (disposed) return;
          problem.textContent = error.message;
          entry.input.setAttribute('aria-invalid', 'true');
          submit.disabled = entry.input.readOnly = false;
          entry.input.focus();
        }
      });
      next.append(button('Back', 'text-button signin-back', cancel), heading,
        el('p', 'signin-body', 'Open Brightspace in your browser and paste its address. McMaster uses avenue.mcmaster.ca.'), form);
      root.replaceChildren(next);
      window.loading.enter([next], 'screen-in');
      entry.input.focus();
    }

    // The school's own sign-in pages, in their own window. The app only learns whether Brightspace let the person in.
    function openOwnPages() {
      const next = el('section', 'signin-screen');
      const heading = el('h1', 'signin-title', 'Sign in on your school’s page');
      heading.tabIndex = -1;
      next.append(button('Cancel', 'text-button signin-back', cancel), heading,
        el('p', 'signin-body', 'Your school’s Brightspace opened in a new window. Sign in there as you usually do. The window closes by itself when you are in.'));
      root.replaceChildren(next);
      heading.focus();
      inWindow = true;
      api.connect(site).then(() => {
        inWindow = false;
        if (!disposed) render({ step: 'done' });
      }, (error) => {
        inWindow = false;
        if (!disposed) render({ step: 'failed', message: error.message, recoverable: true });
      });
    }

    function open() {
      attempt = null;
      latest = 0;
      screen = null;
      const mine = ++opening;
      const shell = el('section', 'signin-screen');
      const heading = el('h1', 'signin-title', 'Opening sign-in');
      heading.tabIndex = -1;
      shell.append(button('Cancel', 'text-button signin-back', cancel), heading);
      root.replaceChildren(shell);
      const finish = window.loading.begin(root, { placeholder, label: 'Loading sign-in' });
      api.signInOpen(site).then((result) => {
        if (result.ownPages) {
          finish();
          if (!disposed && mine === opening) openOwnPages();
          return;
        }
        if (disposed || mine !== opening) { void api.signInCancel(site, result.attempt).catch(() => {}); return; }
        attempt = result.attempt;
        for (const packet of early.splice(0)) receive(packet);
      }).catch(() => {
        finish();
        if (mine === opening) render({ step: 'failed', message: 'Could not open the sign-in page.', recoverable: true });
      });
    }
    if (school === undefined) open(); else askSchool();

    return Object.freeze({ destroy: () => close(true), cancel });
  }

  window.signinPanel = Object.freeze({ mount, placeholder });
})();
