import { describe, expect, it } from "vite-plus/test";

import { BUILTIN_OPS, evaluateJointDriveExpr } from "./inkJoints.ts";

describe("evaluateJointDriveExpr", () => {
  it("evaluates arithmetic, sequential let bindings, trig, deg->rad/rad->deg, pi and unit suffixes", () => {
    expect(evaluateJointDriveExpr("(* -1 (- deploy 130))", { deploy: 65 })).toBeCloseTo(65, 12);
    expect(
      evaluateJointDriveExpr(
        "(let ((a (deg->rad (* -1 (- deploy 130)))) (s (sin a)) (c (cos a))) (+ (* 10 s) (* 20 c)))",
        { deploy: 40 },
      ),
    ).toBeCloseTo(10, 12);
    expect(evaluateJointDriveExpr("(rad->deg (/ pi 2))", {})).toBeCloseTo(90, 12);
    expect(evaluateJointDriveExpr("(/ 180deg 1deg)", {})).toBeCloseTo(180, 12);
    expect(evaluateJointDriveExpr("(clamp (- x 5) 0 10)", { x: 20 })).toBe(10);
  });

  it("converts angle arguments once, including scaled and let-bound angles", () => {
    expect(evaluateJointDriveExpr("(sin 30deg)", {})).toBeCloseTo(0.5, 12);
    expect(evaluateJointDriveExpr("(cos 1rad)", {})).toBeCloseTo(Math.cos(1), 12);
    expect(evaluateJointDriveExpr("(let ((a (* 3 10deg))) (tan (+ a 15deg)))", {})).toBeCloseTo(
      1,
      12,
    );
    expect(evaluateJointDriveExpr("(sin (deg->rad 30deg))", {})).toBeCloseTo(0.5, 12);
    expect(evaluateJointDriveExpr("(sin (/ 1rad 1rad))", {})).toBeCloseTo(Math.sin(1), 12);
  });

  it("passes angles through rad->deg unchanged, as the kernel does", () => {
    // `ink check` reports (rad->deg a) as 20 for a = 20deg: the angle is already in degrees.
    expect(evaluateJointDriveExpr("(rad->deg 20deg)", {})).toBeCloseTo(20, 12);
    expect(evaluateJointDriveExpr("(rad->deg 1rad)", {})).toBeCloseTo(180 / Math.PI, 12);
    expect(evaluateJointDriveExpr("(sin (rad->deg 30deg))", {})).toBeCloseTo(Math.sin(30), 12);
    expect(evaluateJointDriveExpr("(rad->deg (/ 1rad 1deg))", {})).toBeCloseTo(
      (180 / Math.PI) ** 2,
      9,
    );
  });

  it("returns null on division by zero, unknown symbols, malformed syntax or excessive nesting", () => {
    expect(evaluateJointDriveExpr("(/ 1 0)", {})).toBeNull();
    expect(evaluateJointDriveExpr("(+ missing 1)", {})).toBeNull();
    expect(evaluateJointDriveExpr("(unknown-fn 1)", {})).toBeNull();
    expect(evaluateJointDriveExpr("(+ 1 2", {})).toBeNull();
    expect(evaluateJointDriveExpr("", {})).toBeNull();
    const deep = "(".repeat(80) + "+ 1 1" + ")".repeat(80);
    expect(evaluateJointDriveExpr(deep, {})).toBeNull();
  });

  it("evaluates every operator it lists as built in, and nothing else", () => {
    // The server only emits formulas whose operators are all in BUILTIN_OPS; each must evaluate.
    const evaluates = (op: string) =>
      op === "let"
        ? evaluateJointDriveExpr("(let ((x 0.5)) x)", {}) === 0.5
        : [1, 2, 3].some((arity) => {
            const args = Array.from({ length: arity }, () => "0.5").join(" ");
            return evaluateJointDriveExpr(`(${op} ${args})`, {}) !== null;
          });
    expect([...BUILTIN_OPS].filter((op) => !evaluates(op))).toEqual([]);
    expect(evaluateJointDriveExpr("(hypot 3 4)", {})).toBeNull();
  });
});
