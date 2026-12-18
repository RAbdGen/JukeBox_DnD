// Notification de mise à jour (#63) : un toast persistant dans #toast-container.
// L'état vient du main process ; describeUpdate() (backend/updater.js) dit quoi afficher.
import { describeUpdate } from '../backend/updater.js';

export function createUpdateNotice({ container, api, t }) {
    let toast = null;
    let lastState = { status: 'idle' };
    let shown = null; // `${status}` affiché : tant qu'il ne change pas, seule la progression est mise à jour

    const remove = () => {
        if (!toast) return;
        const leaving = toast;
        toast = null;
        shown = null;
        leaving.classList.add('toast-leaving');
        leaving.addEventListener('animationend', () => leaving.remove(), { once: true });
    };

    function build(view) {
        toast = document.createElement('div');
        toast.className = 'toast update-toast';
        toast.setAttribute('role', 'status'); // annonce polie, sans voler le focus
        toast.setAttribute('aria-live', 'polite');

        const message = document.createElement('span');
        message.className = 'toast-message';
        message.textContent = t(view.messageKey, view.vars);
        toast.append(message);

        if (view.progress !== undefined) {
            // La valeur est dans la barre ; le texte du pourcentage est masqué aux lecteurs d'écran
            // pour que la zone « live » n'annonce pas chaque pour cent.
            const percent = document.createElement('span');
            percent.className = 'update-percent';
            percent.setAttribute('aria-hidden', 'true');
            const bar = document.createElement('div');
            bar.className = 'update-progress';
            bar.setAttribute('role', 'progressbar');
            bar.setAttribute('aria-label', t('update.progressLabel'));
            bar.setAttribute('aria-valuemin', '0');
            bar.setAttribute('aria-valuemax', '100');
            bar.innerHTML = '<div class="update-progress-fill"></div>';
            toast.append(percent, bar);
        }

        for (const action of view.actions) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'toast-undo-btn';
            button.textContent = t(action.labelKey);
            button.addEventListener('click', () => api[`${action.id}Update`]());
            toast.append(button);
        }
        container.appendChild(toast);
    }

    function updateProgress(percent) {
        toast.querySelector('.update-percent').textContent = `${percent} %`;
        const bar = toast.querySelector('.update-progress');
        bar.setAttribute('aria-valuenow', String(percent));
        bar.firstChild.style.transform = `scaleX(${percent / 100})`;
    }

    function render(state = lastState, { rebuild = false } = {}) {
        lastState = state;
        const view = describeUpdate(state);
        if (!view) return remove();
        if (rebuild || !toast || shown !== state.status) {
            if (toast) toast.remove();
            build(view);
            shown = state.status;
        }
        if (view.progress !== undefined) updateProgress(view.progress);
    }

    return {
        render,
        /** Changement de langue : reconstruit le toast avec les nouveaux textes */
        refresh: () => render(lastState, { rebuild: true }),
    };
}
