import { MERCHANT } from "@/lib/merchant";

// Докупка мест идёт только через CyberSource (подписка агентства с автопродлением). Агентствам без
// такой подписки (старые тестовые, созданные админом) онлайн-докупка недоступна — только поддержка.
// Модуль без серверных зависимостей: используется и страницей агентства (клиент), и роутами.
export const TOPUP_UNAVAILABLE_MSG = `Suplimentarea locurilor nu este disponibilă online pentru această agenție. Contactați suportul: ${MERCHANT.email}.`;
