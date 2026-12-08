// Сброс экрана «Verificare imobil» по клику на логотип. На /app/cadastru ссылка ведёт на тот же URL —
// Next делает мягкую навигацию и состояние страницы не меняется. Поэтому Topbar перехватывает
// обычный левый клик (без модификаторов: средний клик, Ctrl/Cmd/Shift/Alt работают как ссылка) и шлёт
// событие; страница по событию меняет key корневого компонента — всё состояние (номер, результат RBI,
// шаги, блоки, предзагрузка) поднимается заново, идущие запросы отменяются в очистке эффектов.
// Сброс ничего не отправляет на сервер: платных запросов нет, лимит не возвращается.
// На других страницах логотип ведёт как раньше.

export const CADASTRU_PATH = "/app/cadastru";
export const CADASTRU_RESET_EVENT = "imoghid:cadastru-reset";

export type ClickLike = {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
};

export function shouldResetOnLogoClick(pathname: string | null | undefined, e: ClickLike): boolean {
  const onScreen = pathname === CADASTRU_PATH || pathname === `${CADASTRU_PATH}/`;
  return onScreen && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented;
}

export function requestCadastruReset(target: EventTarget = window): void {
  target.dispatchEvent(new Event(CADASTRU_RESET_EVENT));
}

export function onCadastruReset(cb: () => void, target: EventTarget = window): () => void {
  target.addEventListener(CADASTRU_RESET_EVENT, cb);
  return () => target.removeEventListener(CADASTRU_RESET_EVENT, cb);
}
