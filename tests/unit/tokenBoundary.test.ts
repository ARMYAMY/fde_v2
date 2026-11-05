import { SignJWT, decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { getAppSecretBytes } from "../../api/lib/env";
import { issueAccessToken, verifyAccessToken } from "../../api/services/authToken";
import { hashPassword, verifyPassword } from "../../api/services/passwords";

describe("signed token boundary",()=>{
  it("keeps seven-day validity and rejects an expired signed token",async()=>{
    const claims=decodeJwt(await issueAccessToken(123,4));
    expect(claims.sub).toBe("123");expect(claims.tv).toBe(4);
    expect(claims.exp!-claims.iat!).toBe(7*24*3600);
    const expired=await new SignJWT({tv:4}).setSubject("123").setProtectedHeader({alg:"HS256"}).setExpirationTime(1).sign(getAppSecretBytes());
    expect(await verifyAccessToken(expired)).toBeNull();
  });
  it.each([
    {sub:"0",tv:0},{sub:"-1",tv:0},{sub:"1.5",tv:0},{sub:"invalid",tv:0},
    {sub:"1",tv:-1},{sub:"1",tv:1.5},{sub:"1",tv:"invalid"},{sub:"1"},{tv:0},
  ])("rejects a correctly signed but invalid identity payload %#",async(payload)=>{
    const token=await new SignJWT(payload).setProtectedHeader({alg:"HS256"}).setExpirationTime("1h").sign(getAppSecretBytes());
    expect(await verifyAccessToken(token)).toBeNull();
  });
  it("rejects a different signing key and a different algorithm",async()=>{
    const wrongKey=await new SignJWT({sub:"1",tv:0}).setProtectedHeader({alg:"HS256"}).setExpirationTime("1h").sign(new Uint8Array(64).fill(7));
    const wrongAlgorithm=await new SignJWT({sub:"1",tv:0}).setProtectedHeader({alg:"HS384"}).setExpirationTime("1h").sign(getAppSecretBytes());
    expect(await verifyAccessToken(wrongKey)).toBeNull();
    expect(await verifyAccessToken(wrongAlgorithm)).toBeNull();
  });
});

describe("password verification",()=>{
  it("uses independent salts and rejects a different password",async()=>{
    const password="synthetic-only-password";
    const first=await hashPassword(password), second=await hashPassword(password);
    expect(first).not.toBe(second);expect(first).not.toContain(password);
    expect(await verifyPassword(password,first)).toEqual({ok:true,needUpgrade:false});
    expect(await verifyPassword("different-password",first)).toEqual({ok:false,needUpgrade:false});
  });
  it.each(["scrypt:","scrypt:salt:","scrypt::00","scrypt:salt:zz","scrypt:salt:00","not-a-hash"])("fails closed for malformed stored password %s",async stored=>{
    expect(await verifyPassword("synthetic-password",stored)).toEqual({ok:false,needUpgrade:false});
  });
});
