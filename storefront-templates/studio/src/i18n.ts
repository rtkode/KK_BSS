/** The few words the shop itself writes (buttons, labels). Everything else is the partner's
 *  own text from the builder. English and Spanish; the shop's language picks one. */
import { store } from "@kit/store";

const es: Record<string, string> = {
  "from": "desde", "plans": "planes", "plan": "plan", "Buy now": "Comprar", "Search": "Buscar",
  "Popular:": "Populares:", "Show plans": "Ver planes", "See all destinations": "Ver todos los destinos",
  "No match for": "Nada coincide con", "Loading…": "Cargando…", "days": "días", "Data only": "Solo datos",
  "countries": "países", "Best value": "Mejor precio", "Popular": "Popular", "Works in": "Funciona en",
  "Regional & global": "Regionales y globales", "only": "solo", "No plans on sale here right now.": "No hay planes a la venta aquí ahora.",
  "Plans couldn't be loaded. Please try again.": "No se pudieron cargar los planes. Inténtalo de nuevo.",
  "We don't cover that one yet": "Aún no cubrimos ese destino", "All destinations": "Todos los destinos",
  "Sign in": "Iniciar sesión", "My account": "Mi cuenta", "Menu": "Menú", "Close": "Cerrar",
  "Your details": "Tus datos", "Email address": "Correo electrónico", "We send your eSIM QR code here": "Aquí te enviamos el código QR de tu eSIM",
  "Offers": "Ofertas", "Order summary": "Resumen del pedido", "Validity": "Validez", "Includes": "Incluye", "Price": "Precio",
  "Discount": "Descuento", "Total": "Total", "Paid": "Pagado", "Payment coming soon": "Pago disponible pronto",
  "Not available here": "No disponible aquí", "Paying…": "Pagando…", "Opening secure payment…": "Abriendo el pago seguro…",
  "Pay": "Pagar", "Secure payment page · eSIM by email": "Pago seguro · eSIM por correo", "Back": "Volver",
  "Test mode: pay with card 4242 4242 4242 4242, any future date and any CVC. No real money is charged.":
    "Modo de prueba: paga con la tarjeta 4242 4242 4242 4242, cualquier fecha futura y cualquier CVC. No se cobra dinero real.",
  "Still needed:": "Falta:", "Something went wrong.": "Algo salió mal.", "Confirming your payment…": "Confirmando tu pago…",
  "This only takes a few seconds.": "Solo tarda unos segundos.", "Payment not completed": "Pago no completado",
  "No money was taken. You can try again any time.": "No se cobró nada. Puedes intentarlo de nuevo cuando quieras.",
  "This order was refunded": "Este pedido fue reembolsado", "Try paying again": "Intentar pagar de nuevo",
  "Choose a plan": "Elegir un plan", "Back to the shop": "Volver a la tienda", "Order": "Pedido", "Plan": "Plan",
  "Payment received — you're connected!": "Pago recibido: ¡ya tienes conexión!", "Loading your order…": "Cargando tu pedido…",
  "Test payment · no real money charged": "Pago de prueba · sin cobro real", "Paid with": "Pagado con", "from your wallet": "de tu monedero",
  "Your eSIM QR code is on its way to": "Tu código QR de la eSIM va de camino a", "Ends in": "Termina en",
  "Secure payments": "Pagos seguros", "All rights reserved.": "Todos los derechos reservados.",
  "Top up my wallet": "Recargar mi monedero", "bonus": "de regalo", "Email": "Correo", "Phone": "Teléfono", "Hours": "Horario",
  "Hidden": "Oculto", "Hidden on phones": "Oculto en móviles", "Hidden on desktops": "Oculto en ordenadores",
  "Close this message": "Cerrar este aviso", "Page not found": "Página no encontrada", "Go to the home page": "Ir al inicio",
  "Tokens are off for this shop: customers don't see this block.": "Los tokens están desactivados: los clientes no ven este bloque.",
  "No offers are running now: customers don't see this block.": "No hay ofertas activas: los clientes no ven este bloque.",
  "Add a video link.": "Añade el enlace de un vídeo.", "Add a picture.": "Añade una imagen.", "Pick a catalogue.": "Elige un catálogo.",
  "This sale has ended: customers don't see this block.": "La oferta ha terminado: los clientes no ven este bloque.",
  "day": "d", "hrs": "h", "min": "min", "sec": "s", "Code": "Código", "Copied": "Copiado", "Copy": "Copiar",
};

const lang = (store.language || "en").slice(0, 2).toLowerCase();

export function tr(text: string): string {
  return lang === "es" ? es[text] ?? text : text;
}
