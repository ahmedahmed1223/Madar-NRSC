// First-party single-step OGraf v1 component; no external resources or code.
export class MadarGraphic extends HTMLElement {
  #panel;
  #title;
  #subtitle;
  #step;

  async load({ data }) {
    const shadow = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    const styles = document.createElement('style');
    styles.textContent = `
      :host { display: block; width: 100%; height: 100%; font-family: system-ui, sans-serif; }
      section { position: absolute; inset-inline-start: 8%; inset-block-end: 16%; direction: rtl;
                max-inline-size: 76%; padding: 12px 30px; color: white; background: #102b45; }
      section[hidden] { display: none; }
      section[data-kind="place"] { inset-block-end: auto; inset-block-start: 10%; }
      section[data-kind="intro"] { inset-inline: 14%; inset-block-end: 35%; text-align: center; }
      section > small { display: block; font-size: 30px; }
      strong, span { display: block; overflow-wrap: anywhere; }
      strong { font-size: 58px; }
      span { font-size: 36px; }
    `;
    this.#panel = document.createElement('section');
    this.#panel.lang = 'ar';
    this.#panel.dir = 'rtl';
    this.#panel.dataset.kind = this.constructor.kind;
    this.#panel.hidden = true;
    this.#title = document.createElement('strong');
    this.#subtitle = document.createElement('span');
    if (this.constructor.kind === 'notice') {
      const label = document.createElement('small');
      label.textContent = 'تنويه';
      this.#panel.append(label);
    }
    this.#panel.append(this.#title, this.#subtitle);
    shadow.replaceChildren(styles, this.#panel);
    this.#step = undefined;
    await this.updateAction({ data });
    return { statusCode: 200 };
  }

  async playAction({ goto, delta = 1 } = {}) {
    const target = goto !== undefined ? goto : (this.#step ?? -1) + delta;
    this.#step = target === 0 ? 0 : undefined;
    this.#panel.hidden = this.#step === undefined;
    return { statusCode: 200, currentStep: this.#step };
  }

  async updateAction({ data = {} }) {
    if (typeof data.title === 'string') this.#title.textContent = data.title;
    if (typeof data.subtitle === 'string') this.#subtitle.textContent = data.subtitle;
    return { statusCode: 200 };
  }

  async stopAction() {
    this.#step = undefined;
    this.#panel.hidden = true;
    return { statusCode: 200 };
  }

  async customAction() {
    return { statusCode: 404, statusMessage: "No custom actions are defined." };
  }

  async dispose() {
    this.shadowRoot?.replaceChildren();
    this.#step = undefined;
    return { statusCode: 200 };
  }
}
