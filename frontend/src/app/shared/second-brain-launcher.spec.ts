import {describe,it,expect} from "vitest";
import {privateCaptureUrl} from "./second-brain-launcher.component";
describe("private Second Brain launcher",()=>{
 it("accepts only canonical user-entered root HTTPS tailnet address",()=>{
  expect(privateCaptureUrl("https://my-device.example-tail.ts.net:9443/")).toBe("https://my-device.example-tail.ts.net:9443/");
  expect(privateCaptureUrl("https://my-device.example-tail.ts.net")).toBe("https://my-device.example-tail.ts.net/");
 });
 it("rejects credentials, secrets in query/hash/path, external addresses and non-HTTPS",()=>{
  for(const raw of ["http://my-device.example-tail.ts.net:9443/","https://user:pass@my-device.example-tail.ts.net/","https://my-device.example-tail.ts.net/?key=x","https://my-device.example-tail.ts.net/#token=x","https://my-device.example-tail.ts.net/api","https://my-device.example-tail.ts.net:4433/","https://my-device.example-tail.ts.net.evil.example/","https://example.com/","javascript:alert(1)","https://my-device.example-tail.ts.net/\n"])expect(privateCaptureUrl(raw)).toBeNull();
 })
});
