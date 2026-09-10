import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { fdeStaff, fdeStaffProjects, customers } from "@db/schema";
import { eq, sql, like, and, or } from "drizzle-orm";

// Helper: compute workload from project count
function computeWorkload(projectCount: number): { label: string; color: string } {
  if (projectCount <= 1) return { label: "空闲", color: "#22c55e" };
  if (projectCount <= 3) return { label: "半饱和", color: "#eab308" };
  if (projectCount <= 5) return { label: "饱和", color: "#f97316" };
  return { label: "超负荷", color: "#ef4444" };
}

export const staffRouter = createRouter({
  // ── List staff (with workload calc + optional filters) ──
  list: protectedQuery
    .input(
      z.object({
        role: z.string().optional(),
        status: z.string().optional(),
        search: z.string().optional(),
      }).optional()
    )
    .query(async ({ input }) => {
      const db = getDb();
      let query = db.select().from(fdeStaff);
      const conditions = [];

      if (input?.role) conditions.push(eq(fdeStaff.role, input.role));
      if (input?.status) conditions.push(eq(fdeStaff.status, input.status));
      if (input?.search?.trim()) {
        const s = `%${input.search.trim()}%`;
        conditions.push(or(like(fdeStaff.name, s), like(fdeStaff.expertise, s)));
      }

      const staffList = conditions.length > 0
        ? await query.where(and(...conditions)).orderBy(fdeStaff.name)
        : await query.orderBy(fdeStaff.name);

      // Count active projects for each staff
      const result = [];
      for (const s of staffList) {
        const countResult = await db
          .select({ count: sql<number>`count(*)` })
          .from(fdeStaffProjects)
          .where(and(eq(fdeStaffProjects.staffId, s.id), eq(fdeStaffProjects.status, "进行中")));
        const projectCount = countResult[0].count;
        result.push({
          ...s,
          projectCount,
          workload: computeWorkload(projectCount),
        });
      }
      return result;
    }),

  // ── Get single staff with projects ────────────────────
  getById: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const staffResult = await db
        .select()
        .from(fdeStaff)
        .where(eq(fdeStaff.id, input.id))
        .limit(1);
      if (staffResult.length === 0) return null;

      const staff = staffResult[0];

      // Get active project count
      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(fdeStaffProjects)
        .where(and(eq(fdeStaffProjects.staffId, staff.id), eq(fdeStaffProjects.status, "进行中")));
      const projectCount = countResult[0].count;

      // Get project list with customer names
      const projects = await db
        .select({
          id: fdeStaffProjects.id,
          staffId: fdeStaffProjects.staffId,
          customerId: fdeStaffProjects.customerId,
          customerName: customers.name,
          roleInProject: fdeStaffProjects.roleInProject,
          projectContent: fdeStaffProjects.projectContent,
          startDate: fdeStaffProjects.startDate,
          endDate: fdeStaffProjects.endDate,
          status: fdeStaffProjects.status,
          createdAt: fdeStaffProjects.createdAt,
        })
        .from(fdeStaffProjects)
        .leftJoin(customers, eq(fdeStaffProjects.customerId, customers.id))
        .where(eq(fdeStaffProjects.staffId, staff.id))
        .orderBy(fdeStaffProjects.createdAt);

      return {
        ...staff,
        projectCount,
        workload: computeWorkload(projectCount),
        projects,
      };
    }),

  // ── Create staff ──────────────────────────────────────
  create: protectedQuery
    .input(
      z.object({
        name: z.string().min(1).max(50),
        role: z.string().default("初级FDE"),
        expertise: z.array(z.string()).default([]),
        status: z.string().default("在岗"),
        phone: z.string().optional(),
        email: z.string().optional(),
        entryDate: z.string().optional(),
        remark: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const result = await db.insert(fdeStaff).values({
        name: input.name,
        role: input.role,
        expertise: JSON.stringify(input.expertise),
        status: input.status,
        phone: input.phone || null,
        email: input.email || null,
        entryDate: input.entryDate || null,
        remark: input.remark || null,
      }).returning({ id: fdeStaff.id });
      return { success: true, id: result[0].id };
    }),

  // ── Update staff ──────────────────────────────────────
  update: protectedQuery
    .input(
      z.object({
        id: z.number().int(),
        name: z.string().min(1).max(50).optional(),
        role: z.string().optional(),
        expertise: z.array(z.string()).optional(),
        status: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        entryDate: z.string().optional(),
        remark: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = { updatedAt: new Date() };

      if (updates.name !== undefined) updateData.name = updates.name;
      if (updates.role !== undefined) updateData.role = updates.role;
      if (updates.expertise !== undefined) updateData.expertise = JSON.stringify(updates.expertise);
      if (updates.status !== undefined) updateData.status = updates.status;
      if (updates.phone !== undefined) updateData.phone = updates.phone;
      if (updates.email !== undefined) updateData.email = updates.email;
      if (updates.entryDate !== undefined) updateData.entryDate = updates.entryDate;
      if (updates.remark !== undefined) updateData.remark = updates.remark;

      await db.update(fdeStaff).set(updateData).where(eq(fdeStaff.id, id));
      return { success: true };
    }),

  // ── Delete staff (check no projects first) ────────────
  delete: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const projectCount = await db
        .select({ count: sql<number>`count(*)` })
        .from(fdeStaffProjects)
        .where(eq(fdeStaffProjects.staffId, input.id));
      if (projectCount[0].count > 0) {
        throw new Error("该人员有关联项目，请先移除项目分配后再删除");
      }
      await db.delete(fdeStaff).where(eq(fdeStaff.id, input.id));
      return { success: true };
    }),
});

// ── Staff Project Router ────────────────────────────────

export const staffProjectRouter = createRouter({
  // ── Assign project to staff ───────────────────────────
  assign: protectedQuery
    .input(
      z.object({
        staffId: z.number().int(),
        customerId: z.number().int(),
        roleInProject: z.string().default("协助"),
        projectContent: z.string().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      // Check if already assigned
      const existing = await db
        .select()
        .from(fdeStaffProjects)
        .where(
          and(
            eq(fdeStaffProjects.staffId, input.staffId),
            eq(fdeStaffProjects.customerId, input.customerId),
            eq(fdeStaffProjects.status, "进行中")
          )
        )
        .limit(1);
      if (existing.length > 0) {
        throw new Error("该人员已分配到此项目");
      }
      const result = await db.insert(fdeStaffProjects).values({
        staffId: input.staffId,
        customerId: input.customerId,
        roleInProject: input.roleInProject,
        projectContent: input.projectContent || null,
        startDate: input.startDate || null,
        endDate: input.endDate || null,
      }).returning({ id: fdeStaffProjects.id });
      return { success: true, id: result[0].id };
    }),

  // ── Update assignment ─────────────────────────────────
  update: protectedQuery
    .input(
      z.object({
        id: z.number().int(),
        roleInProject: z.string().optional(),
        projectContent: z.string().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        status: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.roleInProject !== undefined) updateData.roleInProject = updates.roleInProject;
      if (updates.projectContent !== undefined) updateData.projectContent = updates.projectContent;
      if (updates.startDate !== undefined) updateData.startDate = updates.startDate;
      if (updates.endDate !== undefined) updateData.endDate = updates.endDate;
      if (updates.status !== undefined) updateData.status = updates.status;
      await db.update(fdeStaffProjects).set(updateData).where(eq(fdeStaffProjects.id, id));
      return { success: true };
    }),

  // ── Remove assignment ─────────────────────────────────
  remove: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.delete(fdeStaffProjects).where(eq(fdeStaffProjects.id, input.id));
      return { success: true };
    }),

  // ── List projects by staff ────────────────────────────
  listByStaff: protectedQuery
    .input(z.object({ staffId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select({
          id: fdeStaffProjects.id,
          staffId: fdeStaffProjects.staffId,
          customerId: fdeStaffProjects.customerId,
          customerName: customers.name,
          roleInProject: fdeStaffProjects.roleInProject,
          projectContent: fdeStaffProjects.projectContent,
          startDate: fdeStaffProjects.startDate,
          endDate: fdeStaffProjects.endDate,
          status: fdeStaffProjects.status,
          createdAt: fdeStaffProjects.createdAt,
        })
        .from(fdeStaffProjects)
        .leftJoin(customers, eq(fdeStaffProjects.customerId, customers.id))
        .where(eq(fdeStaffProjects.staffId, input.staffId))
        .orderBy(fdeStaffProjects.createdAt);
    }),

  // ── List staff by customer ────────────────────────────
  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select({
          id: fdeStaffProjects.id,
          staffId: fdeStaffProjects.staffId,
          staffName: fdeStaff.name,
          customerId: fdeStaffProjects.customerId,
          roleInProject: fdeStaffProjects.roleInProject,
          projectContent: fdeStaffProjects.projectContent,
          startDate: fdeStaffProjects.startDate,
          endDate: fdeStaffProjects.endDate,
          status: fdeStaffProjects.status,
        })
        .from(fdeStaffProjects)
        .leftJoin(fdeStaff, eq(fdeStaffProjects.staffId, fdeStaff.id))
        .where(eq(fdeStaffProjects.customerId, input.customerId))
        .orderBy(fdeStaffProjects.createdAt);
    }),
});
