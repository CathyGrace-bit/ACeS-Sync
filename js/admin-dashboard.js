/* =========================================
   ACeS SYNC - ADMIN DASHBOARD
   SUPABASE + LOCAL DATA PRESERVATION
========================================= */

"use strict";

const DATA_KEY = "acesSyncData_v1";
const SESSION_KEY = "acesSyncSession_v1";

let systemData = {
    students: [],
    payments: [],
    permits: [],
    calendarEvents: [],
    announcements: [],
    concerns: [],
    feeSchedules: []
};

let calendarDate = new Date();
let editingFeeScheduleId = null;

// =========================================
// STORAGE
// =========================================

function loadSystemData() {
    try {
        const saved = JSON.parse(localStorage.getItem(DATA_KEY));

        if (saved && typeof saved === "object") {
            systemData = {
                ...systemData,
                ...saved
            };

            Object.keys(systemData).forEach(key => {
                if (!Array.isArray(systemData[key])) {
                    systemData[key] = [];
                }
            });
        }
    } catch (error) {
        console.error("Local data loading error:", error);
        alert("Unable to read local saved data.");
    }
}

function saveSystemData() {
    try {
        localStorage.setItem(DATA_KEY, JSON.stringify(systemData));
        return true;
    } catch (error) {
        console.error("Local save error:", error);
        alert("Unable to save local data. Browser storage may be full.");
        return false;
    }
}

// =========================================
// GENERAL HELPERS
// =========================================

function money(amount) {
    return Number(amount || 0).toLocaleString("en-PH", {
        style: "currency",
        currency: "PHP",
        minimumFractionDigits: 2
    });
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

function getStudentId(student) {
    return String(student.studentID ?? student.id ?? "");
}

function getStudentName(student) {
    return student.studentName ?? student.name ?? "";
}

function getDiscountedTuition(student) {
    if (student.discountedTuition !== undefined) {
        return Number(student.discountedTuition) || 0;
    }

    const tuition = Number(student.tuition) || 0;
    const discount = Number(student.discountPercent) || 0;

    return tuition - tuition * discount / 100;
}

function getStudentPaid(student) {
    return Number(student.paid) || 0;
}

function getStudentBalance(student) {
    if (student.balance !== undefined) {
        return Math.max(0, Number(student.balance) || 0);
    }

    return Math.max(
        0,
        getDiscountedTuition(student) - getStudentPaid(student)
    );
}

function getPaymentStatus(student) {
    const tuition = getDiscountedTuition(student);
    const paid = getStudentPaid(student);

    if (tuition <= 0 || paid <= 0) return "No Payment";
    if (paid >= tuition) return "Fully Paid";

    return "Partial";
}

function findStudent(studentId) {
    return systemData.students.find(student =>
        getStudentId(student).toLowerCase() ===
        String(studentId).toLowerCase()
    );
}

function getStudentByDatabaseId(databaseId) {
    return systemData.students.find(student =>
        String(student.dbId || "") === String(databaseId)
    );
}

async function getAdminUserId() {
    const { data, error } = await supabaseClient.auth.getUser();

    if (error || !data.user) {
        throw new Error("Admin session not found. Please log in again.");
    }

    return data.user.id;
}

// =========================================
// SUPABASE DATA LOADING
// =========================================

async function loadStudentsFromSupabase() {
    const { data, error } = await supabaseClient
        .from("students")
        .select("*")
        .order("created_at", { ascending: false });

    if (error) throw error;

    const remoteStudents = data || [];

    remoteStudents.forEach(row => {
        const student = {
            dbId: row.id,
            studentID: row.student_id,
            id: row.student_id,
            name: row.full_name,
            studentName: row.full_name,
            course: row.course || "",
            grade: row.grade_year || "",
            section: row.section || "",
            semester: row.semester || "",
            tuition: Number(row.tuition) || 0,
            discountPercent: Number(row.discount_percent) || 0,
            discountedTuition: Number(row.discounted_tuition) || 0,
            paid: Number(row.paid_total) || 0,
            balance: Number(row.balance) || 0,
            status: row.payment_status || "No Payment",
            dateRegistered: row.created_at || ""
        };

        const index = systemData.students.findIndex(existing =>
            getStudentId(existing).toLowerCase() ===
            String(row.student_id).toLowerCase()
        );

        if (index >= 0) {
            systemData.students[index] = {
                ...systemData.students[index],
                ...student
            };
        } else {
            systemData.students.push(student);
        }
    });
}

async function loadPaymentsFromSupabase() {
    const { data, error } = await supabaseClient
        .from("payments")
        .select(`
            id,
            student_id,
            amount,
            payment_type,
            reference_number,
            payment_date,
            status,
            verified_by,
            verified_at,
            created_at,
            students (
                student_id,
                full_name
            )
        `)
        .order("created_at", { ascending: false });

    if (error) throw error;

    const remotePayments = data || [];

    remotePayments.forEach(row => {
        const student = getStudentByDatabaseId(row.student_id);

        const payment = {
            id: row.id,
            studentDbId: row.student_id,
            studentId: row.students?.student_id || getStudentId(student || {}),
            studentName: row.students?.full_name || getStudentName(student || {}),
            amount: Number(row.amount) || 0,
            reference: row.reference_number || "",
            method: row.payment_type || "",
            status: row.status || "Pending",
            date: row.payment_date || row.created_at || "",
            verifiedBy: row.verified_by,
            verifiedAt: row.verified_at,
            remote: true
        };

        const index = systemData.payments.findIndex(existing =>
            String(existing.id) === String(row.id)
        );

        if (index >= 0) {
            systemData.payments[index] = payment;
        } else {
            systemData.payments.push(payment);
        }
    });
}

async function refreshSupabaseData() {
    if (typeof supabaseClient === "undefined") {
        throw new Error("Supabase is not initialized.");
    }

    await loadStudentsFromSupabase();
    await loadPaymentsFromSupabase();

    saveSystemData();
    renderDashboard();
    renderNotifications();
}

// =========================================
// FEE MANAGEMENT
// =========================================

function normalizeFeeValue(value) {
    return String(value ?? "").trim().toLowerCase();
}

function findFeeSchedule(course, year, semester) {
    return systemData.feeSchedules.find(schedule =>
        normalizeFeeValue(schedule.course) === normalizeFeeValue(course) &&
        normalizeFeeValue(schedule.year) === normalizeFeeValue(year) &&
        normalizeFeeValue(schedule.semester) === normalizeFeeValue(semester)
    ) || null;
}

function updateAutomaticTuition() {
    const course = document.getElementById("studentCourse")?.value || "";
    const year = document.getElementById("studentGrade")?.value || "";
    const semester = document.getElementById("studentSemester")?.value || "";
    const tuitionInput = document.getElementById("tuitionExact");
    const message = document.getElementById("tuitionAutoMessage");

    if (!tuitionInput) return;

    if (!course || !year || !semester) {
        tuitionInput.value = "";
        if (message) message.textContent =
            "Select Course, Year, and Semester to load tuition fee.";
        updateTuitionPreview();
        return;
    }

    const schedule = findFeeSchedule(course, year, semester);

    if (!schedule) {
        tuitionInput.value = "";
        if (message) {
            message.textContent =
                "No matching fee schedule found. Add it first in Fee Management.";
            message.style.color = "#c0392b";
        }
        updateTuitionPreview();
        return;
    }

    tuitionInput.value = Number(schedule.amount).toFixed(2);

    if (message) {
        message.textContent =
            `Tuition loaded: ${money(schedule.amount)} (${course} • ${year} • ${semester})`;
        message.style.color = "#16845b";
    }

    updateTuitionPreview();
}

function renderFeeSchedules() {
    const table = document.getElementById("feeTable");
    if (!table) return;

    const headerRow = table.closest("table")?.querySelector("thead tr");

    if (headerRow && !headerRow.querySelector("[data-fee-action-heading]")) {
        const heading = document.createElement("th");
        heading.textContent = "Actions";
        heading.dataset.feeActionHeading = "true";
        headerRow.appendChild(heading);
    }

    if (!systemData.feeSchedules.length) {
        table.innerHTML = `
            <tr><td colspan="5" class="empty-state">
                No fee schedules added yet.
            </td></tr>`;
        return;
    }

    table.innerHTML = systemData.feeSchedules.map(schedule => `
        <tr>
            <td>${escapeHTML(schedule.course)}</td>
            <td>${escapeHTML(schedule.year)}</td>
            <td>${escapeHTML(schedule.semester)}</td>
            <td>${money(schedule.amount)}</td>
            <td>
                <div class="button-group">
                    <button type="button" class="white-button"
                        data-edit-fee="${escapeHTML(schedule.id)}">Edit</button>
                    <button type="button" class="white-button"
                        data-delete-fee="${escapeHTML(schedule.id)}">Delete</button>
                </div>
            </td>
        </tr>
    `).join("");
}

function saveFeeSchedule(event) {
    event?.preventDefault();

    const course = document.getElementById("feeCourse")?.value || "";
    const year = document.getElementById("feeYear")?.value || "";
    const semester = document.getElementById("feeSemester")?.value || "";
    const amount = Number(document.getElementById("feeAmount")?.value);

    if (!course || !year || !semester || !Number.isFinite(amount) || amount <= 0) {
        alert("Please complete all fee schedule fields.");
        return;
    }

    const duplicate = findFeeSchedule(course, year, semester);

    if (duplicate && duplicate.id !== editingFeeScheduleId) {
        if (!confirm("A matching fee schedule exists. Update its amount?")) return;
        editingFeeScheduleId = duplicate.id;
    }

    let schedule = systemData.feeSchedules.find(item =>
        String(item.id) === String(editingFeeScheduleId)
    );

    if (schedule) {
        Object.assign(schedule, { course, year, semester, amount });
    } else {
        schedule = {
            id: "FEE-" + Date.now(),
            course,
            year,
            semester,
            amount,
            createdAt: new Date().toISOString()
        };
        systemData.feeSchedules.push(schedule);
    }

    if (!saveSystemData()) return;

    document.getElementById("feeForm")?.reset();
    editingFeeScheduleId = null;

    const button = document.querySelector("#feeForm button[type='submit']");
    if (button) button.textContent = "Save Fee Schedule";

    renderFeeSchedules();
    updateAutomaticTuition();
    alert("Fee schedule successfully saved.");
}

function editFeeSchedule(id) {
    const schedule = systemData.feeSchedules.find(item =>
        String(item.id) === String(id)
    );
    if (!schedule) return;

    document.getElementById("feeCourse").value = schedule.course;
    document.getElementById("feeYear").value = schedule.year;
    document.getElementById("feeSemester").value = schedule.semester;
    document.getElementById("feeAmount").value = schedule.amount;

    editingFeeScheduleId = schedule.id;

    const button = document.querySelector("#feeForm button[type='submit']");
    if (button) button.textContent = "Update Fee Schedule";

    document.getElementById("feeForm")?.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });
}

function deleteFeeSchedule(id) {
    const index = systemData.feeSchedules.findIndex(item =>
        String(item.id) === String(id)
    );
    if (index < 0) return;

    const schedule = systemData.feeSchedules[index];

    if (!confirm(`Delete fee schedule for ${schedule.course} • ${schedule.year} • ${schedule.semester}?`)) {
        return;
    }

    const removed = systemData.feeSchedules.splice(index, 1)[0];

    if (!saveSystemData()) {
        systemData.feeSchedules.splice(index, 0, removed);
        return;
    }

    if (String(editingFeeScheduleId) === String(id)) {
        editingFeeScheduleId = null;
        document.getElementById("feeForm")?.reset();
    }

    renderFeeSchedules();
    updateAutomaticTuition();
}

// =========================================
// STUDENT REGISTRATION + INITIAL PAYMENT
// =========================================

async function addStudent() {
    const id = document.getElementById("studentID")?.value.trim();
    const name = document.getElementById("studentName")?.value.trim();
    const grade = document.getElementById("studentGrade")?.value;
    const course = document.getElementById("studentCourse")?.value;
    const semester = document.getElementById("studentSemester")?.value;
    const section = document.getElementById("studentSectionAdmin")?.value.trim();

    const feeSchedule = findFeeSchedule(course, grade, semester);
    const tuition = feeSchedule ? Number(feeSchedule.amount) : 0;

    const discountPercent = Number(
        document.getElementById("discountPercent")?.value || 0
    );

    const paid = Number(
        document.getElementById("paidExact")?.value || 0
    );

    if (!id || !name || !grade || !course || !semester || !section) {
        alert("Please complete all student information.");
        return;
    }

    if (!feeSchedule || tuition <= 0) {
        alert("No matching fee schedule found. Add it first in Fee Management.");
        return;
    }

    if (!Number.isFinite(discountPercent) ||
        discountPercent < 0 || discountPercent > 100) {
        alert("Discount must be between 0 and 100 percent.");
        return;
    }

    if (!Number.isFinite(paid) || paid < 0) {
        alert("Please enter a valid initial payment.");
        return;
    }

    if (findStudent(id)) {
        alert("This Student ID is already registered locally.");
        return;
    }

    if (typeof supabaseClient === "undefined") {
        alert("Supabase is not initialized.");
        return;
    }

    const discountedTuition = tuition - tuition * discountPercent / 100;

    if (paid > discountedTuition) {
        alert("Initial payment cannot exceed discounted tuition.");
        return;
    }

    const balance = Math.max(0, discountedTuition - paid);
    const paymentStatus = paid >= discountedTuition
        ? "Fully Paid"
        : paid > 0 ? "Partial" : "No Payment";

    const now = new Date().toISOString();

    try {
        const { data: existing, error: checkError } = await supabaseClient
            .from("students")
            .select("id")
            .eq("student_id", id)
            .maybeSingle();

        if (checkError) throw checkError;

        if (existing) {
            alert("This Student ID already exists in Supabase.");
            return;
        }

        const { data: adminId } = await supabaseClient.auth.getUser();

        if (!adminId?.user) {
            throw new Error("Admin session expired. Please log in again.");
        }

        // Save student first with zero paid amount.
        // Initial payment is recorded separately below.
        const { data, error } = await supabaseClient
            .from("students")
            .insert({
                student_id: id,
                full_name: name,
                course,
                grade_year: grade,
                section,
                semester,
                tuition,
                discount_percent: discountPercent,
                discounted_tuition: discountedTuition,
                paid_total: 0,
                balance: discountedTuition,
                payment_status: "No Payment",
                enrollment_status: "active"
            })
            .select()
            .single();

        if (error) throw error;

        const student = {
            dbId: data.id,
            id,
            studentID: id,
            name,
            studentName: name,
            grade,
            course,
            semester,
            section,
            tuition,
            discountPercent,
            discountedTuition,
            paid: 0,
            balance: discountedTuition,
            status: "No Payment",
            dateRegistered: now
        };

        systemData.students.push(student);

        // Save initial payment to Supabase if amount is above zero.
        if (paid > 0) {
            const { data: paymentData, error: paymentError } =
                await supabaseClient
                    .from("payments")
                    .insert({
                        student_id: data.id,
                        amount: paid,
                        payment_type: "Initial Payment",
                        reference_number: "INITIAL-" + id,
                        payment_date: now.slice(0, 10),
                        status: "Approved",
                        verified_by: adminId.user.id,
                        verified_at: now
                    })
                    .select()
                    .single();

            if (paymentError) {
                saveSystemData();
                renderDashboard();

                alert(
                    "Student was saved successfully, but the initial payment was not saved.\n\n" +
                    "Please check the Payments section and database permissions.\n\n" +
                    paymentError.message
                );
                return;
            }

            const { error: updateError } = await supabaseClient
                .from("students")
                .update({
                    paid_total: paid,
                    balance,
                    payment_status: paymentStatus
                })
                .eq("id", data.id);

            if (updateError) {
                console.error("Student balance update error:", updateError);
                alert(
                    "Payment was saved, but the student balance update failed. " +
                    "Please check the student record."
                );
            }

            student.paid = paid;
            student.balance = balance;
            student.status = paymentStatus;

            systemData.payments.push({
                id: paymentData.id,
                studentDbId: data.id,
                studentId: id,
                studentName: name,
                amount: paid,
                reference: "INITIAL-" + id,
                method: "Initial Payment",
                status: "Approved",
                date: now,
                remote: true
            });
        }

        saveSystemData();
        renderDashboard();
        renderNotifications();
        clearStudentForm();

        alert("Student successfully registered!");

    } catch (error) {
        console.error("Student registration error:", error);
        alert("Unable to register student:\n" + error.message);
    }
}

// =========================================
// STUDENT FORM + TUITION PREVIEW
// =========================================

function clearStudentForm() {
    [
        "studentID",
        "studentName",
        "studentGrade",
        "studentCourse",
        "studentSemester",
        "studentSectionAdmin",
        "tuitionExact",
        "discountPercent",
        "paidExact"
    ].forEach(id => {
        const field = document.getElementById(id);
        if (field) field.value = "";
    });

    const discount = document.getElementById("discountPercent");
    const paid = document.getElementById("paidExact");

    if (discount) discount.value = "0";
    if (paid) paid.value = "0";

    updateAutomaticTuition();
    updateTuitionPreview();
}

function updateTuitionPreview() {
    const tuition = Number(document.getElementById("tuitionExact")?.value) || 0;
    const discount = Number(document.getElementById("discountPercent")?.value) || 0;
    const paid = Number(document.getElementById("paidExact")?.value) || 0;

    const discounted = tuition - tuition * discount / 100;
    const balance = Math.max(0, discounted - paid);

    const discountedDisplay = document.getElementById("discountedTuition");
    const balanceDisplay = document.getElementById("initialBalance");

    if (discountedDisplay) discountedDisplay.textContent = money(discounted);
    if (balanceDisplay) balanceDisplay.textContent = money(balance);
}

// =========================================
// STUDENT TABLE
// =========================================

function renderStudentTable() {
    const table = document.getElementById("adminTable");
    if (!table) return;

    const search = (document.getElementById("searchStudent")?.value || "").toLowerCase();
    const course = document.getElementById("filterCourse")?.value || "";
    const year = document.getElementById("filterYear")?.value || "";
    const section = (document.getElementById("filterSection")?.value || "").toLowerCase();

    const filtered = systemData.students.filter(student =>
        (
            getStudentId(student).toLowerCase().includes(search) ||
            String(getStudentName(student)).toLowerCase().includes(search)
        ) &&
        (!course || student.course === course) &&
        (!year || student.grade === year) &&
        (!section || String(student.section || "").toLowerCase().includes(section))
    );

    if (!filtered.length) {
        table.innerHTML = `
            <tr><td colspan="9" class="empty-state">
                No student records found.
            </td></tr>`;
    } else {
        table.innerHTML = filtered.map(student => `
            <tr>
                <td>${escapeHTML(getStudentId(student))}</td>
                <td>${escapeHTML(getStudentName(student))}</td>
                <td>${escapeHTML(student.course)}</td>
                <td>${escapeHTML(student.grade)}</td>
                <td>${escapeHTML(student.section)}</td>
                <td>${money(getDiscountedTuition(student))}</td>
                <td>${money(getStudentPaid(student))}</td>
                <td>${money(getStudentBalance(student))}</td>
                <td>${escapeHTML(getPaymentStatus(student))}</td>
            </tr>
        `).join("");
    }

    const countText = document.getElementById("countText");
    if (countText) {
        countText.textContent =
            `Showing ${filtered.length} of ${systemData.students.length} students`;
    }
}

// =========================================
// DASHBOARD STATISTICS
// =========================================

function renderStatistics() {
    const approved = systemData.payments
        .filter(payment => String(payment.status).toLowerCase() === "approved")
        .reduce((total, payment) => total + (Number(payment.amount) || 0), 0);

    const studentCount = document.getElementById("totalStudents");
    const totalPayments = document.getElementById("totalPayments");
    const permitsCount = document.getElementById("permitsCount");

    if (studentCount) studentCount.textContent = systemData.students.length;
    if (totalPayments) totalPayments.textContent = money(approved);
    if (permitsCount) permitsCount.textContent = systemData.permits.length;

    const latest = systemData.permits.at(-1);

    const permitNumber = document.getElementById("lastPermit");
    const permitDate = document.getElementById("lastPermitDate");

    if (permitNumber) {
        permitNumber.textContent = latest
            ? latest.permitNumber || latest.id || "Generated"
            : "—";
    }

    if (permitDate) {
        permitDate.textContent = latest?.date
            ? new Date(latest.date).toLocaleDateString()
            : latest ? "Permit generated" : "No permits yet";
    }
}

// =========================================
// PAYMENT VERIFICATION
// =========================================

function renderPendingPayments() {
    const container = document.getElementById("pendingPayments");
    if (!container) return;

    const pending = systemData.payments.filter(payment =>
        String(payment.status).toLowerCase() === "pending"
    );

    if (!pending.length) {
        container.innerHTML = `<p class="empty-state">No pending payments.</p>`;
        return;
    }

    container.innerHTML = pending.map(payment => `
        <article class="payment-item">
            <div>
                <strong>${escapeHTML(payment.studentName || payment.studentId)}</strong>
                <p>Reference: ${escapeHTML(payment.reference || "—")}</p>
                <p>Method: ${escapeHTML(payment.method || "—")}</p>
                <strong>${money(payment.amount)}</strong>
            </div>
            <div class="button-group">
                <button type="button" class="gold-button"
                    onclick="verifyPayment('${escapeHTML(payment.id)}')">
                    Approve
                </button>
                <button type="button" class="white-button"
                    onclick="rejectPayment('${escapeHTML(payment.id)}')">
                    Reject
                </button>
            </div>
        </article>
    `).join("");
}

async function verifyPayment(paymentId) {
    const payment = systemData.payments.find(item =>
        String(item.id) === String(paymentId)
    );

    if (!payment || String(payment.status).toLowerCase() !== "pending") return;

    const student = payment.studentDbId
        ? getStudentByDatabaseId(payment.studentDbId)
        : findStudent(payment.studentId);

    if (!student || !student.dbId) {
        alert("Student database record not found. Payment cannot be approved.");
        return;
    }

    const amount = Number(payment.amount) || 0;
    const balance = getStudentBalance(student);

    if (amount <= 0 || amount > balance) {
        alert("Invalid payment amount or payment exceeds the student's balance.");
        return;
    }

    if (!confirm(`Approve payment of ${money(amount)}?`)) return;

    try {
        const adminId = await getAdminUserId();
        const now = new Date().toISOString();

        const newPaid = getStudentPaid(student) + amount;
        const newBalance = Math.max(0, getDiscountedTuition(student) - newPaid);
        const newStatus = newBalance <= 0
            ? "Fully Paid"
            : newPaid > 0 ? "Partial" : "No Payment";

        const { error: paymentError } = await supabaseClient
            .from("payments")
            .update({
                status: "Approved",
                verified_by: adminId,
                verified_at: now
            })
            .eq("id", paymentId);

        if (paymentError) throw paymentError;

        const { error: studentError } = await supabaseClient
            .from("students")
            .update({
                paid_total: newPaid,
                balance: newBalance,
                payment_status: newStatus
            })
            .eq("id", student.dbId);

        if (studentError) {
            alert(
                "Payment was approved, but student balance update failed:\n" +
                studentError.message
            );
        }

        payment.status = "Approved";
        payment.verifiedAt = now;
        payment.verifiedBy = adminId;

        student.paid = newPaid;
        student.balance = newBalance;
        student.status = newStatus;

        saveSystemData();
        renderDashboard();
        renderNotifications();

        alert("Payment successfully approved.");

    } catch (error) {
        console.error("Payment approval error:", error);
        alert("Unable to approve payment:\n" + error.message);
    }
}

async function rejectPayment(paymentId) {
    const payment = systemData.payments.find(item =>
        String(item.id) === String(paymentId)
    );

    if (!payment || String(payment.status).toLowerCase() !== "pending") return;

    if (!confirm("Are you sure you want to reject this payment?")) return;

    try {
        const adminId = await getAdminUserId();
        const now = new Date().toISOString();

        const { error } = await supabaseClient
            .from("payments")
            .update({
                status: "Rejected",
                verified_by: adminId,
                verified_at: now
            })
            .eq("id", paymentId);

        if (error) throw error;

        payment.status = "Rejected";
        payment.verifiedAt = now;
        payment.verifiedBy = adminId;

        saveSystemData();
        renderDashboard();
        renderNotifications();

        alert("Payment has been rejected.");

    } catch (error) {
        console.error("Payment rejection error:", error);
        alert("Unable to reject payment:\n" + error.message);
    }
}

// =========================================
// CALENDAR
// =========================================

function openCalendar() {
    const panel = document.getElementById("calendarPanel");
    const notifications = document.getElementById("notificationPanel");

    if (!panel) return;

    notifications?.classList.add("hidden");
    panel.classList.toggle("hidden");

    if (!panel.classList.contains("hidden")) {
        calendarDate = new Date();
        renderCalendar();
        renderUpcomingEvents();
    }
}

function closeCalendar() {
    document.getElementById("calendarPanel")?.classList.add("hidden");
}

function formatDateForInput(date) {
    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
}

function formatEventDate(dateString) {
    if (!dateString) return "Date not set";

    const [year, month, day] = dateString.split("-").map(Number);

    return new Date(year, month - 1, day).toLocaleDateString("en-PH", {
        month: "long",
        day: "numeric",
        year: "numeric"
    });
}

function renderCalendar() {
    const grid = document.getElementById("calendarGrid");
    const label = document.getElementById("calendarMonth");

    if (!grid || !label) return;

    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const days = new Date(year, month + 1, 0).getDate();

    label.textContent = calendarDate.toLocaleDateString("en-US", {
        month: "long",
        year: "numeric"
    });

    const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

    let html = weekdays.map(day =>
        `<div class="calendar-weekday">${day}</div>`
    ).join("");

    for (let i = 0; i < firstDay; i++) {
        html += `<div class="calendar-day empty-day"></div>`;
    }

    const today = formatDateForInput(new Date());

    for (let day = 1; day <= days; day++) {
        const date = formatDateForInput(new Date(year, month, day));
        const count = systemData.calendarEvents.filter(event =>
            event.date === date
        ).length;

        html += `
            <button type="button"
                class="calendar-day ${date === today ? "today" : ""} ${count ? "has-event" : ""}"
                data-calendar-date="${date}">
                <span>${day}</span>
                ${count ? `<small>${count} event(s)</small>` : ""}
            </button>`;
    }

    grid.innerHTML = html;
}

function changeCalendarMonth(amount) {
    calendarDate.setMonth(calendarDate.getMonth() + amount);
    renderCalendar();
    renderUpcomingEvents();
}

function selectCalendarDate(date) {
    const input = document.getElementById("eventDate");
    if (input) input.value = date;
    renderUpcomingEvents(date);
}

function addCalendarEvent() {
    const titleInput = document.getElementById("eventTitle");
    const dateInput = document.getElementById("eventDate");
    const timeInput = document.getElementById("eventTime");
    const descriptionInput = document.getElementById("eventDescription");

    if (!titleInput || !dateInput || !timeInput || !descriptionInput) {
        alert("Calendar form fields are missing.");
        return;
    }

    const title = titleInput.value.trim();
    const date = dateInput.value;
    const time = timeInput.value;
    const description = descriptionInput.value.trim();

    if (!title || !date || !time) {
        alert("Please enter event title, date, and time.");
        return;
    }

    const event = {
        id: "EVENT-" + Date.now(),
        title,
        date,
        time,
        description,
        createdAt: new Date().toISOString()
    };

    systemData.calendarEvents.push(event);

    if (!saveSystemData()) {
        systemData.calendarEvents.pop();
        return;
    }

    const [year, month] = date.split("-").map(Number);
    calendarDate = new Date(year, month - 1, 1);

    titleInput.value = "";
    dateInput.value = "";
    timeInput.value = "";
    descriptionInput.value = "";

    renderCalendar();
    renderUpcomingEvents();
    renderNotifications();

    alert("School event successfully added!");
}

function renderUpcomingEvents(selectedDate = "") {
    const container = document.getElementById("upcomingEvents");
    if (!container) return;

    const today = formatDateForInput(new Date());

    let events = systemData.calendarEvents.filter(event =>
        selectedDate
            ? event.date === selectedDate
            : event.date >= today
    );

    events.sort((a, b) =>
        `${a.date}T${a.time || "00:00"}`.localeCompare(
            `${b.date}T${b.time || "00:00"}`
        )
    );

    if (!events.length) {
        container.innerHTML = `
            <p class="empty-state">
                ${selectedDate ? "No events scheduled for this date." : "No upcoming events."}
            </p>`;
        return;
    }

    container.innerHTML = events.map(event => `
        <article class="calendar-event-item">
            <div>
                <strong>${escapeHTML(event.title)}</strong>
                <p>${formatEventDate(event.date)} • ${escapeHTML(event.time || "Time not set")}</p>
                ${event.description ? `<p>${escapeHTML(event.description)}</p>` : ""}
            </div>
            <button type="button" class="white-button"
                data-delete-event="${escapeHTML(event.id)}">Delete</button>
        </article>
    `).join("");
}

function deleteCalendarEvent(id) {
    const index = systemData.calendarEvents.findIndex(event =>
        String(event.id) === String(id)
    );

    if (index < 0) return;

    const event = systemData.calendarEvents[index];

    if (!confirm(`Delete "${event.title}" from the calendar?`)) return;

    systemData.calendarEvents.splice(index, 1);

    if (!saveSystemData()) return;

    renderCalendar();
    renderUpcomingEvents();
    renderNotifications();
}

// =========================================
// NOTIFICATIONS
// =========================================

function getDashboardNotifications() {
    const notifications = [];

    systemData.payments
        .filter(payment => String(payment.status).toLowerCase() === "pending")
        .forEach(payment => {
            notifications.push({
                type: "Payment",
                title: "Pending payment verification",
                message: `${payment.studentName || payment.studentId || "Student"} submitted ${money(payment.amount)}.`,
                page: "paymentVerification"
            });
        });

    systemData.concerns.forEach(concern => {
        const status = String(concern.status || "Pending").toLowerCase();

        if (status !== "resolved" && status !== "replied") {
            notifications.push({
                type: "Concern",
                title: "Student concern",
                message: concern.studentName || concern.studentId || "A student submitted a concern.",
                page: "studentConcerns"
            });
        }
    });

    const today = formatDateForInput(new Date());

    systemData.calendarEvents
        .filter(event => event.date >= today)
        .forEach(event => {
            notifications.push({
                type: "Calendar",
                title: "Upcoming school event",
                message: `${event.title} — ${formatEventDate(event.date)}`,
                page: "calendar"
            });
        });

    return notifications;
}

function renderNotifications() {
    const container = document.getElementById("notificationList");
    const count = document.getElementById("notificationCount");
    const notifications = getDashboardNotifications();

    if (count) {
        count.textContent = notifications.length;
        count.classList.toggle("hidden", notifications.length === 0);
    }

    if (!container) return;

    if (!notifications.length) {
        container.innerHTML = `<p class="empty-state">No notifications yet.</p>`;
        return;
    }

    container.innerHTML = notifications.map(notification => `
        <button type="button" class="notification-item"
            data-notification-page="${escapeHTML(notification.page)}">
            <small>${escapeHTML(notification.type)}</small>
            <strong>${escapeHTML(notification.title)}</strong>
            <p>${escapeHTML(notification.message)}</p>
        </button>
    `).join("");
}

function openNotifications() {
    const panel = document.getElementById("notificationPanel");
    if (!panel) return;

    document.getElementById("calendarPanel")?.classList.add("hidden");
    renderNotifications();
    panel.classList.toggle("hidden");
}

// =========================================
// GLOBAL SEARCH
// =========================================

function handleGlobalSearch() {
    const input = document.getElementById("globalSearch");
    if (!input) return;

    const query = input.value.trim().toLowerCase();
    if (!query) return;

    const student = systemData.students.find(item =>
        getStudentId(item).toLowerCase().includes(query) ||
        String(getStudentName(item)).toLowerCase().includes(query)
    );

    const payment = systemData.payments.find(item =>
        String(item.studentId || "").toLowerCase().includes(query) ||
        String(item.studentName || "").toLowerCase().includes(query) ||
        String(item.reference || "").toLowerCase().includes(query)
    );

    const permit = systemData.permits.find(item =>
        String(item.studentId || "").toLowerCase().includes(query) ||
        String(item.studentName || "").toLowerCase().includes(query) ||
        String(item.permitNumber || item.id || "").toLowerCase().includes(query)
    );

    let page = "";

    if (student) {
        page = "studentRecords";
        const search = document.getElementById("searchStudent");
        if (search) {
            search.value = query;
            renderStudentTable();
        }
    } else if (payment) {
        page = "paymentVerification";
    } else if (permit) {
        page = "acesPermits";
        const search = document.getElementById("searchPermit");
        if (search) search.value = query;
    }

    if (!page) {
        alert("No matching student, payment, or permit was found.");
        return;
    }

    document.querySelector(
        `.sidebar-nav [data-page="${page}"]`
    )?.click();

    document.getElementById("calendarPanel")?.classList.add("hidden");
    document.getElementById("notificationPanel")?.classList.add("hidden");
}

// =========================================
// CSV HELPERS
// =========================================

function parseCSVLine(line) {
    const values = [];
    let value = "";
    let insideQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const character = line[i];

        if (character === '"') {
            if (insideQuotes && line[i + 1] === '"') {
                value += '"';
                i++;
            } else {
                insideQuotes = !insideQuotes;
            }
        } else if (character === "," && !insideQuotes) {
            values.push(value.trim());
            value = "";
        } else {
            value += character;
        }
    }

    values.push(value.trim());
    return values;
}

function normalizeHeader(value) {
    return String(value || "")
        .replace(/^\uFEFF/, "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
}

// =========================================
// CSV IMPORT - SUPABASE + LOCAL
// =========================================

async function importStudentCSV() {
    const fileInput = document.getElementById("studentCsvFile");
    const status = document.getElementById("importStatus");
    const file = fileInput?.files?.[0];

    if (!file) {
        alert("Please select a CSV file first.");
        return;
    }

    if (!file.name.toLowerCase().endsWith(".csv")) {
        alert("Please select a CSV file.");
        return;
    }

    try {
        const fileText = await file.text();

        const lines = fileText
            .replace(/\r\n/g, "\n")
            .replace(/\r/g, "\n")
            .split("\n")
            .filter(line => line.trim());

        if (lines.length < 2) {
            alert("The CSV file has no student records.");
            return;
        }

        const headers = parseCSVLine(lines[0]).map(normalizeHeader);

        const findColumn = (...names) =>
            headers.findIndex(header => names.includes(header));

        const columns = {
            id: findColumn("studentid", "id"),
            name: findColumn("fullname", "studentname", "name"),
            course: findColumn("course"),
            grade: findColumn("yeargrade", "year", "grade", "yearlevel"),
            section: findColumn("section"),
            tuition: findColumn("originaltuition", "tuition", "tuitionfee"),
            discount: findColumn("discount", "discountpercent"),
            paid: findColumn("amountpaid", "paid", "initialpayment")
        };

        if (Object.entries(columns).some(([key, index]) =>
            index === -1 && !["discount", "paid"].includes(key)
        )) {
            alert(
                "Required CSV columns: Student ID, Full Name, Course, Year / Grade, Section, Original Tuition."
            );
            return;
        }

        const adminId = await getAdminUserId();

        let added = 0;
        let skipped = 0;
        let failed = 0;

        for (let i = 1; i < lines.length; i++) {
            const row = parseCSVLine(lines[i]);

            const value = index =>
                index >= 0 ? String(row[index] || "").trim() : "";

            const id = value(columns.id);
            const name = value(columns.name);
            const course = value(columns.course);
            const grade = value(columns.grade);
            const section = value(columns.section);
            const tuition = Number(value(columns.tuition));
            const discount = Number(value(columns.discount) || 0);
            const paid = Number(value(columns.paid) || 0);

            if (
                !id || !name || !course || !grade || !section ||
                !Number.isFinite(tuition) || tuition <= 0 ||
                !Number.isFinite(discount) || discount < 0 || discount > 100 ||
                !Number.isFinite(paid) || paid < 0
            ) {
                skipped++;
                continue;
            }

            if (findStudent(id)) {
                skipped++;
                continue;
            }

            const discounted = tuition - tuition * discount / 100;

            if (paid > discounted) {
                skipped++;
                continue;
            }

            const now = new Date().toISOString();
            const balance = Math.max(0, discounted - paid);
            const paymentStatus = paid >= discounted
                ? "Fully Paid"
                : paid > 0 ? "Partial" : "No Payment";

            try {
                const { data: existing, error: checkError } = await supabaseClient
                    .from("students")
                    .select("id")
                    .eq("student_id", id)
                    .maybeSingle();

                if (checkError) throw checkError;
                if (existing) {
                    skipped++;
                    continue;
                }

                const { data, error } = await supabaseClient
                    .from("students")
                    .insert({
                        student_id: id,
                        full_name: name,
                        course,
                        grade_year: grade,
                        section,
                        tuition,
                        discount_percent: discount,
                        discounted_tuition: discounted,
                        paid_total: 0,
                        balance: discounted,
                        payment_status: "No Payment",
                        enrollment_status: "active"
                    })
                    .select()
                    .single();

                if (error) throw error;

                if (paid > 0) {
                    const { data: payment, error: paymentError } =
                        await supabaseClient
                            .from("payments")
                            .insert({
                                student_id: data.id,
                                amount: paid,
                                payment_type: "Imported Initial Payment",
                                reference_number: "IMPORT-" + id,
                                payment_date: now.slice(0, 10),
                                status: "Approved",
                                verified_by: adminId,
                                verified_at: now
                            })
                            .select()
                            .single();

                    if (paymentError) {
                        console.error("Imported payment failed:", paymentError);
                        failed++;
                    } else {
                        const { error: updateError } = await supabaseClient
                            .from("students")
                            .update({
                                paid_total: paid,
                                balance,
                                payment_status: paymentStatus
                            })
                            .eq("id", data.id);

                        if (updateError) {
                            console.error("Imported student balance update:", updateError);
                        }

                        systemData.payments.push({
                            id: payment.id,
                            studentDbId: data.id,
                            studentId: id,
                            studentName: name,
                            amount: paid,
                            reference: "IMPORT-" + id,
                            method: "Imported Initial Payment",
                            status: "Approved",
                            date: now,
                            remote: true
                        });
                    }
                }

                systemData.students.push({
                    dbId: data.id,
                    id,
                    studentID: id,
                    name,
                    studentName: name,
                    course,
                    grade,
                    section,
                    tuition,
                    discountPercent: discount,
                    discountedTuition: discounted,
                    paid: paid > 0 && !failed ? paid : 0,
                    balance: paid > 0 && !failed ? balance : discounted,
                    status: paid > 0 && !failed ? paymentStatus : "No Payment",
                    dateRegistered: now
                });

                added++;

            } catch (error) {
                console.error(`CSV row ${i + 1} failed:`, error);
                failed++;
            }
        }

        saveSystemData();
        renderDashboard();
        renderNotifications();

        const result =
            `Import complete: ${added} added, ${skipped} skipped, ${failed} failed.`;

        if (status) status.textContent = result;

        alert(
            `CSV import complete!\n\nAdded: ${added}\nSkipped: ${skipped}\nFailed: ${failed}`
        );

        fileInput.value = "";

    } catch (error) {
        console.error("CSV import error:", error);
        alert("CSV import failed:\n" + error.message);
    }
}

// =========================================
// CSV REPORT DOWNLOAD
// =========================================

function downloadCSVReport() {
    const students = systemData.students;
    const statusDisplay = document.getElementById("csvReportStatus");

    if (!students.length) {
        if (statusDisplay) statusDisplay.textContent =
            "No student records available to export.";
        alert("No student records available to export.");
        return;
    }

    const headers = [
        "Student ID",
        "Full Name",
        "Course",
        "Year / Grade",
        "Section",
        "Original Tuition",
        "Discount (%)",
        "Discounted Tuition",
        "Amount Paid",
        "Remaining Balance",
        "Payment Status",
        "Date Registered"
    ];

    function escapeCSV(value) {
        let text = String(value ?? "");

        if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;

        return '"' + text.replace(/"/g, '""') + '"';
    }

    const rows = students.map(student => [
        getStudentId(student),
        getStudentName(student),
        student.course || "",
        student.grade || "",
        student.section || "",
        Number(student.tuition) || 0,
        Number(student.discountPercent) || 0,
        getDiscountedTuition(student),
        getStudentPaid(student),
        getStudentBalance(student),
        getPaymentStatus(student),
        student.dateRegistered
            ? new Date(student.dateRegistered).toLocaleString("en-PH")
            : ""
    ]);

    const csv = [headers, ...rows]
        .map(row => row.map(escapeCSV).join(","))
        .join("\r\n");

    const blob = new Blob(["\uFEFF" + csv], {
        type: "text/csv;charset=utf-8;"
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const date = new Date().toISOString().slice(0, 10);

    link.href = url;
    link.download = `ACeS-Sync-Student-Report-${date}.csv`;

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setTimeout(() => URL.revokeObjectURL(url), 1000);

    if (statusDisplay) {
        statusDisplay.textContent =
            `Report prepared: ${students.length} student record(s).`;
    }
}

// =========================================
// LOGOUT
// =========================================

async function logout() {
    if (!confirm("Are you sure you want to log out?")) return;

    try {
        if (typeof supabaseClient !== "undefined") {
            const { error } = await supabaseClient.auth.signOut();
            if (error) console.error("Supabase logout error:", error);
        }
    } catch (error) {
        console.error("Logout failed:", error);
    } finally {
        localStorage.removeItem(SESSION_KEY);
        window.location.href = "homepage.html";
    }
}

// =========================================
// DASHBOARD RENDER
// =========================================

function renderDashboard() {
    renderStatistics();
    renderStudentTable();
    renderPendingPayments();
}

// =========================================
// INITIALIZE DASHBOARD
// =========================================

document.addEventListener("DOMContentLoaded", async function () {
    let session = null;

    try {
        session = JSON.parse(localStorage.getItem(SESSION_KEY));
    } catch (error) {
        console.error("Session reading error:", error);
        localStorage.removeItem(SESSION_KEY);
    }

    if (!session || session.role !== "admin") {
        window.location.href = "homepage.html";
        return;
    }

    loadSystemData();

    renderDashboard();
    renderFeeSchedules();
    updateAutomaticTuition();
    updateTuitionPreview();
    renderCalendar();
    renderUpcomingEvents();
    renderNotifications();

    // Load Supabase records.
    try {
        await refreshSupabaseData();
        console.log("ACeS Sync: Supabase students and payments loaded.");
    } catch (error) {
        console.error("Supabase data loading error:", error);
        alert(
            "Unable to load the latest Supabase records.\n\n" +
            "Your locally saved data is still available.\n\n" +
            error.message
        );
    }

    // CSV EXPORT
    document.getElementById("downloadCsvBtn")
        ?.addEventListener("click", downloadCSVReport);

    // CSV IMPORT
    document.getElementById("importCsvBtn")
        ?.addEventListener("click", importStudentCSV);

    // TUITION PREVIEW
    ["tuitionExact", "discountPercent", "paidExact"].forEach(id => {
        document.getElementById(id)?.addEventListener(
            "input",
            updateTuitionPreview
        );
    });

    // AUTOMATIC TUITION LOOKUP
    ["studentCourse", "studentGrade", "studentSemester"].forEach(id => {
        document.getElementById(id)?.addEventListener(
            "change",
            updateAutomaticTuition
        );
    });

    // FEE MANAGEMENT FORM
    document.getElementById("feeForm")
        ?.addEventListener("submit", saveFeeSchedule);

    // FEE EDIT / DELETE
    document.getElementById("feeTable")
        ?.addEventListener("click", event => {
            const edit = event.target.closest("[data-edit-fee]");
            const remove = event.target.closest("[data-delete-fee]");

            if (edit) editFeeSchedule(edit.dataset.editFee);
            if (remove) deleteFeeSchedule(remove.dataset.deleteFee);
        });

    // STUDENT SEARCH / FILTER
    ["searchStudent", "filterCourse", "filterYear", "filterSection"]
        .forEach(id => {
            const field = document.getElementById(id);
            field?.addEventListener("input", renderStudentTable);
            field?.addEventListener("change", renderStudentTable);
        });

    // CALENDAR
    document.getElementById("calendarToggle")
        ?.addEventListener("click", openCalendar);

    document.getElementById("previousMonth")
        ?.addEventListener("click", () => changeCalendarMonth(-1));

    document.getElementById("nextMonth")
        ?.addEventListener("click", () => changeCalendarMonth(1));

    document.getElementById("addEventBtn")
        ?.addEventListener("click", addCalendarEvent);

    document.getElementById("calendarGrid")
        ?.addEventListener("click", event => {
            const button = event.target.closest("[data-calendar-date]");
            if (button) selectCalendarDate(button.dataset.calendarDate);
        });

    document.getElementById("upcomingEvents")
        ?.addEventListener("click", event => {
            const button = event.target.closest("[data-delete-event]");
            if (button) deleteCalendarEvent(button.dataset.deleteEvent);
        });

    // NOTIFICATIONS
    document.getElementById("notificationToggle")
        ?.addEventListener("click", openNotifications);

    document.querySelectorAll("[data-close-panel]").forEach(button => {
        button.addEventListener("click", () => {
            document.getElementById("calendarPanel")?.classList.add("hidden");
            document.getElementById("notificationPanel")?.classList.add("hidden");
        });
    });

    document.getElementById("notificationList")
        ?.addEventListener("click", event => {
            const item = event.target.closest("[data-notification-page]");
            if (!item) return;

            const page = item.dataset.notificationPage;

            document.getElementById("notificationPanel")
                ?.classList.add("hidden");

            if (page === "calendar") {
                openCalendar();
            } else {
                document.querySelector(
                    `.sidebar-nav [data-page="${page}"]`
                )?.click();
            }
        });

    // GLOBAL SEARCH
    document.getElementById("globalSearch")
        ?.addEventListener("keydown", event => {
            if (event.key === "Enter") handleGlobalSearch();
        });

    document.getElementById("globalSearch")
        ?.addEventListener("change", handleGlobalSearch);
});