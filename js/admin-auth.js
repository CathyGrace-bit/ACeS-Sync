
"use strict";

/* =========================================
   ACeS SYNC - ADMIN PAGE AUTHENTICATION
   Protect Admin Dashboard
========================================= */

// Hide Admin Dashboard while checking authentication
const adminPage = document.getElementById("adminPage");

if (adminPage) {
    adminPage.style.visibility = "hidden";
}

document.addEventListener("DOMContentLoaded", async function () {

    try {

        // Check Supabase connection
        if (typeof supabaseClient === "undefined") {
            throw new Error("Supabase is not initialized.");
        }

        // Check active Supabase session
        const { data, error } =
            await supabaseClient.auth.getSession();

        if (error || !data.session) {
            localStorage.removeItem("acesSyncSession_v1");
            window.location.replace("homepage.html");
            return;
        }

        // Check user role in profiles table
        const { data: profile, error: profileError } =
            await supabaseClient
                .from("profiles")
                .select("role")
                .eq("id", data.session.user.id)
                .single();

        if (profileError || profile?.role !== "admin") {

            await supabaseClient.auth.signOut();

            localStorage.removeItem("acesSyncSession_v1");

            window.location.replace("homepage.html");
            return;
        }

        // Show dashboard only after successful verification
        if (adminPage) {
            adminPage.style.visibility = "visible";
        }

        console.log("ACeS Sync: Admin authenticated.");

    } catch (error) {

        console.error("Admin authentication failed:", error);

        localStorage.removeItem("acesSyncSession_v1");

        window.location.replace("homepage.html");
    }

});

