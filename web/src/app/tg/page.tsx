import { redirect } from "next/navigation";

/** Mini App entry (the bot's "Open app" button). The shell signs in; the library is the home screen. */
export default function MiniAppIndex() {
  redirect("/tg/library");
}
