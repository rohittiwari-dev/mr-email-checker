import { getDisposableSet, verifyEmail } from "mr-email-checker";

const report = await verifyEmail("info@yopmail.com");

console.log(report);
