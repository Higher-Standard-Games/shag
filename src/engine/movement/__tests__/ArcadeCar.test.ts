import { describe, expect, it } from "vitest";
import { ArcadeCar } from "../ArcadeCar";

const drive = (car: ArcadeCar, seconds: number, throttle: number, steer = 0) => {
  let x = 0;
  let z = 0;
  for (let t = 0; t < seconds; t += 0.02) {
    const [mx, mz] = car.step(0.02, { throttle, steer });
    x += mx;
    z += mz;
  }
  return [x, z];
};

describe("ArcadeCar", () => {
  it("speeds up to its top speed going north (heading 0 is +z)", () => {
    const car = new ArcadeCar();
    const [x, z] = drive(car, 10, 1);
    expect(car.speed).toBeGreaterThan(300);
    expect(car.speed).toBeLessThanOrEqual(car.spec.maxSpeed);
    expect(Math.abs(x)).toBeLessThan(1e-6);
    expect(z).toBeGreaterThan(1000);
  });

  it("does not turn standing still, and turns clockwise steering right", () => {
    const car = new ArcadeCar();
    drive(car, 1, 0, 1);
    expect(car.heading).toBe(0);
    drive(car, 2, 1, 1);
    expect(car.heading).toBeGreaterThan(0.5);
  });

  it("brakes, then backs up slower than it goes", () => {
    const car = new ArcadeCar();
    drive(car, 3, 1);
    drive(car, 6, -1);
    expect(car.speed).toBeLessThan(0);
    expect(-car.speed).toBeLessThanOrEqual(car.spec.maxReverse);
  });

  it("with no fuel the throttle does nothing but it can still brake", () => {
    const car = new ArcadeCar();
    car.dead = true;
    drive(car, 2, 1);
    expect(car.speed).toBe(0);
    car.dead = false;
    drive(car, 2, 1);
    car.dead = true;
    const before = car.speed;
    drive(car, 0.2, 1);
    expect(car.speed).toBeLessThan(before);
    drive(car, 3, -1);
    expect(car.speed).toBe(0);
  });

  it("a hit bounces back and returns the speed it hit at", () => {
    const car = new ArcadeCar();
    car.speed = 200;
    expect(car.hit(0.25)).toBe(200);
    expect(car.speed).toBe(-50);
  });
});
