import { MyBooking } from "../flow/client/MyBooking";

/**
 * The client's landing page (/home): My booking. One booking in focus, chosen from every artist the
 * client books with, and a quiet list of the others with links to all bookings, vouchers, purchases,
 * earlier-time offers and Discover. Settings sit behind the client's photo, top right.
 * See ../flow/client/MyBooking.tsx and the rules in ../flow/client/bookingView.ts.
 */
export default function ClientHome() {
  return <MyBooking />;
}
